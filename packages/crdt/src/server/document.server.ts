import { DurableObject } from 'cloudflare:workers';
import { DelightError, generateTimestampID } from '@delightstack/utilities';
import {
	LoroDoc,
	VersionVector,
	decodeImportBlobMeta,
	type Frontiers,
	type PeerID,
} from '../loro.server.js';
import { ADDED_COLUMNS, SCHEMA_STATEMENTS } from './schema.js';
import { DEFAULT_SESSION_GAP_MS, deriveSessions } from './sessions.js';
import { decodeFrontier, encodeFrontier, toBase64 } from './frontier.js';
import type {
	Actor,
	ApplyResult,
	Checkpoint,
	CheckpointKind,
	CompactionResult,
	CompactionSkipReason,
	CrdtConfig,
	CrdtSyncResult,
	EditSession,
	Frontier,
	PeerRecord,
	SnapshotRef,
	UpdateMeta,
} from '../types.js';

/** Op-log size that makes compaction worth its CPU. Spike-confirmed at 2MB. */
export const DEFAULT_COMPACT_THRESHOLD_BYTES = 2_000_000;

/**
 * Snapshots above this go to R2 rather than into the Durable Object's SQLite.
 * DO SQLite caps a single value at 2MB; 512KB leaves headroom and keeps the
 * common case (a 20k-word document snapshots at ~159KB) inline, where reading
 * it costs no network round trip.
 */
export const DEFAULT_INLINE_SNAPSHOT_MAX_BYTES = 512_000;

/**
 * The largest blob this class writes into one SQLite row: an update, or a
 * snapshot kept inline. DO SQLite caps a value, and a whole row, at 2MB; the
 * margin leaves room for the row's other columns.
 */
export const MAX_INLINE_BLOB_BYTES = 1_900_000;

/** How long a silent peer keeps history pinned. See {@link CrdtDocumentServer.peerFloor}. */
export const DEFAULT_PEER_FLOOR_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Thrown inside `transactionSync` to roll a compaction back. Never escapes. */
const ROLLBACK = Symbol('crdt.compaction.rollback');

/** Minimal shape of the `SqlStorage` cursor this package consumes. */
interface SqlCursorLike<Row> {
	toArray(): Row[];
	one(): Row;
}

/** Minimal shape of `DurableObjectState` this package consumes. */
interface CrdtStateLike {
	storage: {
		sql: {
			exec<Row = Record<string, unknown>>(
				query: string,
				...bindings: unknown[]
			): SqlCursorLike<Row>;
		};
		transactionSync<T>(callback: () => T): T;
	};
}

/** DO SQLite hands back `ArrayBuffer` for a BLOB; `node:sqlite` hands back bytes. */
function toBytes(value: unknown): Uint8Array {
	if (value instanceof Uint8Array) return value;
	if (value instanceof ArrayBuffer) return new Uint8Array(value);
	throw new DelightError({
		message: 'Stored CRDT blob was not binary.',
		status: 500,
		code: 'crdt_blob_corrupt',
	});
}

/**
 * Export everything a peer with no usable local state needs.
 *
 * A full snapshot is preferred — it carries history, so the receiver can time
 * travel locally. Once the document is shallow that mode throws, and the only
 * thing left to send is the shallow form.
 */
function exportFull(doc: LoroDoc): Uint8Array {
	try {
		return doc.export({ mode: 'snapshot' });
	} catch {
		return doc.export({ mode: 'shallow-snapshot', frontiers: doc.frontiers() });
	}
}

/**
 * Export the state a document is *currently* at, retaining no history.
 *
 * The `frontiers` argument does **not** select the state being exported — it is
 * where the retained history is trimmed back to, and the exported state is
 * always the document's current state. This is the single most expensive
 * misreading of the Loro API (spike finding 1): `export({ mode:
 * 'shallow-snapshot', frontiers: checkpoint_frontier })` on a live document
 * produces the *current* text labelled as a checkpoint. The only correct way to
 * snapshot a past point is to build a document whose current state already is
 * that point, then call this.
 */
function exportShallowHere(doc: LoroDoc): Uint8Array {
	return doc.export({ mode: 'shallow-snapshot', frontiers: doc.frontiers() });
}

/** Whether two `toJSON()` values are equal, whatever order their map keys come in. */
function sameValue(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
		return false;
	}
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		return a.every((item, index) => sameValue(item, b[index]));
	}
	const a_record = a as Record<string, unknown>;
	const b_record = b as Record<string, unknown>;
	const keys = Object.keys(a_record);
	if (keys.length !== Object.keys(b_record).length) return false;
	return keys.every(
		(key) => Object.hasOwn(b_record, key) && sameValue(a_record[key], b_record[key]),
	);
}

/** A snapshot blob, and the document it was proven to rebuild. */
interface ProvenSnapshot {
	kind: 'shallow' | 'full';
	blob: Uint8Array;
	/** A fresh document built from `blob` (plus whatever `extra` imported into it). */
	doc: LoroDoc;
}

/**
 * Export a snapshot of `source` that provably rebuilds it, or `null`.
 *
 * Loro's shallow export of a frontier with several heads is unreliable: with
 * three heads most such blobs throw when imported, and with two some import
 * with the text in a different order. So every candidate is imported into a
 * fresh document and compared with `source` (same frontier, same value)
 * before anything trusts it. A shallow blob that fails is replaced by a
 * `snapshot` export, which carries history and is stored as `full`.
 *
 * `extra` adds a proof on top: it gets the rebuilt document and its pending
 * map, and returns whether the candidate passes.
 */
function exportProven(
	source: LoroDoc,
	kind: 'shallow' | 'full',
	extra?: (rebuilt: LoroDoc, pending: PendingSpans) => boolean,
): ProvenSnapshot | null {
	const frontier = encodeFrontier(source.frontiers());
	let value: unknown;
	const candidates: { kind: 'shallow' | 'full'; exportBlob: () => Uint8Array }[] = [
		{ kind: 'full', exportBlob: () => source.export({ mode: 'snapshot' }) },
	];
	if (kind === 'shallow') {
		candidates.unshift({ kind: 'shallow', exportBlob: () => exportShallowHere(source) });
	}
	for (const candidate of candidates) {
		const doc = new LoroDoc();
		const pending: PendingSpans = new Map();
		let blob: Uint8Array;
		try {
			blob = candidate.exportBlob();
			importTracking(doc, blob, pending);
		} catch {
			continue;
		}
		if (pending.size > 0 || encodeFrontier(doc.frontiers()) !== frontier) continue;
		value ??= source.toJSON();
		if (!sameValue(doc.toJSON(), value)) continue;
		if (extra && !extra(doc, pending)) continue;
		return { kind: candidate.kind, blob, doc };
	}
	return null;
}

/**
 * The ops Loro holds as pending in one document: for each peer, the end of the
 * highest counter span it parked because a dependency had not arrived.
 */
type PendingSpans = Map<PeerID, number>;

/**
 * Import a blob into `doc`, keeping `pending` in step with what Loro parks.
 *
 * Loro has no query for whether a document holds pending ops. Each import's
 * status reports only the spans *that* blob left pending, and an import that
 * fills the gap reports them under `success`, so a single flag could be set
 * but never cleared. A span is resolved once the oplog version covers its end:
 * pending ops are not in the oplog, and a peer's counters enter it in order.
 *
 * Returns whether this blob left anything pending.
 */
function importTracking(doc: LoroDoc, bytes: Uint8Array, pending: PendingSpans): boolean {
	const status = doc.import(bytes);
	const parked = status.pending ?? new Map();
	for (const [peer, span] of parked) {
		pending.set(peer, Math.max(pending.get(peer) ?? 0, span.end));
	}
	if (pending.size === 0) return false;
	const version = doc.oplogVersion();
	for (const [peer, end] of pending) {
		if ((version.get(peer) ?? 0) >= end) pending.delete(peer);
	}
	return [...parked.keys()].some((peer) => pending.has(peer));
}

/** Whether `version` holds any op that `than` lacks. */
function hasOpsBeyond(version: VersionVector, than: VersionVector): boolean {
	// -1: `than` is strictly behind. undefined: concurrent, so each holds ops
	// the other lacks.
	const order = than.compare(version);
	return order === -1 || order === undefined;
}

interface UpdateRow {
	seq: number;
	op_id: string;
	actor: string;
	peer_id: string;
	frontier: string;
	byte_size: number;
	created_at: number;
}

interface SnapshotRow {
	frontier: string;
	kind: string;
	r2_key: string | null;
	blob: unknown;
	byte_size: number;
	covers_seq: number;
	pinned: number;
	created_at: number;
}

interface CheckpointRow {
	id: string;
	kind: string;
	label: string;
	actor: string;
	frontier: string;
	covers_seq: number;
	created_at: number;
}

/** A snapshot blob produced in the async phase of {@link CrdtDocumentServer.compact}. */
interface PreparedSnapshot {
	frontier: Frontier;
	kind: 'shallow' | 'full';
	covers_seq: number;
	pinned: boolean;
	byte_size: number;
	blob: Uint8Array | null;
	r2_key: string | null;
}

/**
 * One collaborative document, stored in one Durable Object.
 *
 * ## What this class owns
 *
 * A single Loro document plus the append-only log that produced it, and
 * everything derived from that pair: edit sessions, named checkpoints, time
 * travel, snapshots and compaction. Loro lives **only** behind this class —
 * consumers never import `loro-crdt`, which is what makes the packaging
 * problem (three published builds, two of which fail in the environment they
 * are resolved into) solvable in one place.
 *
 * ## Sync vs. async
 *
 * `applyUpdate`, `listUpdates`, `listSessions`, `checkpoint`, `restore` and
 * `syncFor` are **synchronous**: DO SQLite is synchronous and Loro is
 * synchronous, so making them async would only add microtask latency to the
 * hot path.
 *
 * `getVersion`, `snapshot` and `compact` are **asynchronous**, which is a
 * deliberate departure from the signature sketched in
 * `04-crdt-and-history.md`. Snapshots above `inline_snapshot_max_bytes` live in
 * R2, and R2 is async; a synchronous `getVersion` could only ever read inline
 * snapshots, which would make the R2 tier unreadable and quietly cap the
 * document size at which history works.
 *
 * ## What it does not own
 *
 * Transport. There is no WebSocket handling here: {@link syncFor} computes what
 * one peer must be sent, and the consuming Durable Object decides how to send
 * it (hibernatable sockets, RPC, HTTP). That keeps this class testable without
 * a runtime and keeps the wire protocol the application's business.
 *
 * Projection. `config.project` is called by {@link runProjection}, which the
 * consumer schedules — the package has no opinion about how long "debounced"
 * is, and a projection is far too expensive to run inside `applyUpdate`.
 */
export class CrdtDocumentServer<Env = unknown> extends DurableObject<Env> {
	readonly crdt_config: CrdtConfig;
	#doc = new LoroDoc();
	/**
	 * What `#doc` holds as pending. A snapshot does not carry pending ops, so
	 * while any are held neither {@link snapshot} nor {@link compact} may run:
	 * the update would be gone by the time its dependency arrived.
	 */
	#pending: PendingSpans = new Map();
	#hydrated = false;
	/** The compaction in progress, which every {@link compact} call joins. */
	#compaction: Promise<CompactionResult> | null = null;

	constructor(ctx: DurableObjectState, env: Env, config: CrdtConfig = {}) {
		super(ctx, env);
		this.crdt_config = config;
		const state = ctx as unknown as CrdtStateLike;
		for (const statement of SCHEMA_STATEMENTS) state.storage.sql.exec(statement);
		for (const added of ADDED_COLUMNS) {
			const columns = state.storage.sql
				.exec<{ name: string }>(`PRAGMA table_info(${added.table})`)
				.toArray();
			if (columns.some((column) => column.name === added.column)) continue;
			state.storage.sql.exec(
				`ALTER TABLE ${added.table} ADD COLUMN ${added.column} ${added.definition}`,
			);
		}
	}

	/* ---------------------------------------------------------------------- */
	/* Internals                                                              */
	/* ---------------------------------------------------------------------- */

	private get sql() {
		return (this.ctx as unknown as CrdtStateLike).storage.sql;
	}

	private get store() {
		return (this.ctx as unknown as CrdtStateLike).storage;
	}

	private get session_gap_ms(): number {
		return this.crdt_config.session_gap_ms ?? DEFAULT_SESSION_GAP_MS;
	}

	/**
	 * Rebuild the in-memory document from durable state, once per instance.
	 *
	 * Newest snapshot first, then every update it does not already cover. Before
	 * the first compaction there is no snapshot and this is a plain replay of
	 * the whole log — which is exactly why compaction exists.
	 *
	 * Hydration is lazy rather than done in `blockConcurrencyWhile`, because it
	 * is synchronous: there is nothing to await, and a lazy check costs one
	 * boolean on every call instead of a promise on every instantiation. An
	 * inline snapshot is always readable here; an R2-tiered one is not (R2 is
	 * async), so the boundary snapshot is deliberately never offloaded — see
	 * {@link compact}.
	 *
	 * A shallow snapshot is skipped while any update it covers is still in the
	 * log. Starting from it would make this instance shallow at that point, and
	 * a peer the previous instance could still serve incrementally would get
	 * `reset`. Compaction deletes the rows its boundary snapshot covers, so a
	 * shallow base never cuts off history that is still stored.
	 *
	 * The document is built aside and adopted only once every import has
	 * succeeded. A hydration that throws leaves this instance unhydrated, so
	 * every later call throws again instead of serving, extending and finally
	 * compacting a partial document.
	 */
	private ensureHydrated(): void {
		if (this.#hydrated) return;
		const doc = new LoroDoc();
		const pending: PendingSpans = new Map();
		const snapshot = this.sql
			.exec<SnapshotRow>(
				`SELECT * FROM crdt_snapshot WHERE blob IS NOT NULL
				 AND (kind = 'full' OR NOT EXISTS (
				   SELECT 1 FROM crdt_update WHERE crdt_update.seq <= crdt_snapshot.covers_seq
				 ))
				 ORDER BY covers_seq DESC, pinned ASC LIMIT 1`,
			)
			.toArray()[0];
		let from_seq = 0;
		if (snapshot) {
			importTracking(doc, toBytes(snapshot.blob), pending);
			from_seq = Number(snapshot.covers_seq);
		}
		const rows = this.sql
			.exec<{ update_blob: unknown }>(
				'SELECT update_blob FROM crdt_update WHERE seq > ? ORDER BY seq ASC',
				from_seq,
			)
			.toArray();
		for (const row of rows) {
			importTracking(doc, toBytes(row.update_blob), pending);
		}
		this.#doc = doc;
		this.#pending = pending;
		this.#hydrated = true;
	}

	/**
	 * Whether the document holds updates whose dependencies have not arrived.
	 * While it does, {@link snapshot} and {@link compact} wait; see
	 * {@link ApplyResult.left_pending} for what a caller should do about it.
	 */
	get has_pending_updates(): boolean {
		this.ensureHydrated();
		return this.#pending.size > 0;
	}

	/** The live document. Read-only by convention: write through {@link applyUpdate}. */
	protected get doc(): LoroDoc {
		this.ensureHydrated();
		return this.#doc;
	}

	/** The document's current frontier. */
	get frontier(): Frontier {
		return encodeFrontier(this.doc.frontiers());
	}

	/**
	 * The highest `seq` the document holds, or 0 for an empty document.
	 *
	 * Not only `MAX(seq)` over the log: a compaction that trims every row
	 * leaves the log empty until the next update, and the head then lives on
	 * as the boundary snapshot's `covers_seq`.
	 */
	get head_seq(): number {
		this.ensureHydrated();
		const row = this.sql
			.exec<{ head: number }>(
				`SELECT MAX(
				   COALESCE((SELECT MAX(seq) FROM crdt_update), 0),
				   COALESCE((SELECT MAX(covers_seq) FROM crdt_snapshot), 0)
				 ) AS head`,
			)
			.one();
		return Number(row.head);
	}

	private lastInsertRowId(): number {
		return Number(
			this.sql.exec<{ id: number }>('SELECT last_insert_rowid() AS id').one().id,
		);
	}

	private sumUpdateBytes(): number {
		const row = this.sql
			.exec<{ total: number | null }>('SELECT SUM(byte_size) AS total FROM crdt_update')
			.toArray()[0];
		return Number(row?.total ?? 0);
	}

	private sumSnapshotBytes(): number {
		const row = this.sql
			.exec<{ total: number | null }>('SELECT SUM(byte_size) AS total FROM crdt_snapshot')
			.toArray()[0];
		return Number(row?.total ?? 0);
	}

	/** Total durable bytes this document occupies — the number invariant 7 is about. */
	storageStats(): { update_bytes: number; snapshot_bytes: number; total_bytes: number } {
		this.ensureHydrated();
		const update_bytes = this.sumUpdateBytes();
		const snapshot_bytes = this.sumSnapshotBytes();
		return { update_bytes, snapshot_bytes, total_bytes: update_bytes + snapshot_bytes };
	}

	/* ---------------------------------------------------------------------- */
	/* Applying updates                                                       */
	/* ---------------------------------------------------------------------- */

	/**
	 * Apply one inbound update blob and append it to the log.
	 *
	 * **Idempotent on `op_id`.** Every mutation in this system crosses at least
	 * one retry boundary (an offline queue drain, a sync replay, an agent
	 * retry), so a repeat is normal traffic rather than an error. A repeat
	 * returns `applied: false` with the *current* frontier, the `seq` of the
	 * original row, and appends nothing: Loro's `import` is idempotent anyway,
	 * so the point of the dedupe is that the **log** does not grow on retries.
	 *
	 * An update whose causal dependencies have not arrived yet is still logged.
	 * Loro parks it as pending and applies it when the gap fills, so the log
	 * stays a faithful record of what arrived, and the frontier recorded on the
	 * row is honestly "where the document was after this arrived" rather than
	 * "where it would be if everything had arrived in order". The result says so
	 * with `left_pending`, because the frontier alone does not: it stays where
	 * it was, and nothing else tells the caller the edit is not in the document.
	 *
	 * An update that depends on history a compaction has trimmed is refused
	 * with 410 `reset_required`: Loro cannot apply it, and neither can it ever
	 * be applied later, so the device has to reset.
	 */
	applyUpdate(op_id: string, actor: Actor, blob: Uint8Array): ApplyResult {
		this.ensureHydrated();
		if (!op_id) {
			throw new DelightError({
				message:
					'An update needs a client-generated op_id so retries can be deduplicated.',
				status: 400,
				code: 'op_id_required',
			});
		}

		const existing = this.sql
			.exec<{ seq: number }>('SELECT seq FROM crdt_update WHERE op_id = ?', op_id)
			.toArray()[0];
		if (existing) {
			return {
				applied: false,
				left_pending: false,
				frontier: this.frontier,
				seq: Number(existing.seq),
			};
		}

		const bytes = toBytes(blob);
		// Checked before the import: a blob the log cannot hold must never reach
		// the live document, or memory would hold ops a restart cannot reproduce.
		if (bytes.byteLength > MAX_INLINE_BLOB_BYTES) {
			throw new DelightError({
				message: 'The update is too large to store.',
				status: 413,
				code: 'update_too_large',
				detail: `op_id ${op_id} is ${bytes.byteLength} bytes; the limit is ${MAX_INLINE_BLOB_BYTES}.`,
			});
		}
		let left_pending: boolean;
		const was_shallow = this.#doc.isShallow();
		try {
			left_pending = importTracking(this.#doc, bytes, this.#pending);
		} catch (cause) {
			// Loro refuses an update by throwing a plain string. A trap is a panic
			// inside Loro, which can leave the document object half-changed, so the
			// live document is rebuilt from the log before anything else touches it.
			const trapped = cause instanceof WebAssembly.RuntimeError;
			if (trapped) this.rehydrate();
			// Dependencies older than the shallow history's start: Loro says so in
			// the string for some shapes of update and panics for others (1.14.1).
			if (String(cause).includes('shallow history') || (trapped && was_shallow)) {
				throw new DelightError({
					message:
						'The update depends on history this document has trimmed. The device must reset: discard its local copy and bootstrap again.',
					status: 410,
					code: 'reset_required',
					detail: `op_id ${op_id}`,
					cause,
				});
			}
			throw new DelightError({
				message: 'The update could not be applied — it is not a valid Loro update blob.',
				status: 400,
				code: 'invalid_update',
				cause,
			});
		}

		const frontier = encodeFrontier(this.#doc.frontiers());
		// The DO's clock, never the client's: `created_at` orders the history
		// rail and groups sessions, and a device with a skewed clock must not be
		// able to reorder anyone else's edits.
		const created_at = Date.now();
		try {
			this.sql.exec(
				`INSERT INTO crdt_update (op_id, actor, peer_id, update_blob, frontier, byte_size, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?)`,
				op_id,
				actor,
				peerOf(bytes),
				bytes,
				frontier,
				bytes.byteLength,
				created_at,
			);
		} catch (cause) {
			// The import already changed the live document. Without the row a
			// restart would not reproduce it, and later updates would be logged
			// against a state nobody can rebuild, so drop back to what is stored.
			this.rehydrate();
			throw new DelightError({
				message: 'The update could not be stored.',
				status: 500,
				code: 'update_not_persisted',
				detail: `op_id ${op_id}`,
				cause,
			});
		}
		return { applied: true, left_pending, frontier, seq: this.lastInsertRowId() };
	}

	/** Throw away the in-memory document and rebuild it from SQLite. */
	private rehydrate(): void {
		this.#doc = new LoroDoc();
		this.#pending = new Map();
		this.#hydrated = false;
		this.ensureHydrated();
	}

	/* ---------------------------------------------------------------------- */
	/* History                                                                */
	/* ---------------------------------------------------------------------- */

	/**
	 * Op-log metadata, oldest first. Never reads an update blob — `byte_size` is
	 * a stored column, so listing a 40,000-op history is a narrow row scan and
	 * nothing is decoded.
	 */
	listUpdates(opts: { from?: number; to?: number; limit?: number } = {}): UpdateMeta[] {
		this.ensureHydrated();
		const from = opts.from ?? 0;
		const to = opts.to ?? Number.MAX_SAFE_INTEGER;
		const limit = opts.limit ?? -1;
		return this.sql
			.exec<UpdateRow>(
				`SELECT seq, op_id, actor, peer_id, frontier, byte_size, created_at
				 FROM crdt_update WHERE seq > ? AND seq <= ? ORDER BY seq ASC LIMIT ?`,
				from,
				to,
				limit,
			)
			.toArray()
			.map((row) => ({
				seq: Number(row.seq),
				op_id: row.op_id,
				actor: row.actor,
				peer_id: row.peer_id,
				frontier: row.frontier,
				byte_size: Number(row.byte_size),
				created_at: Number(row.created_at),
			}));
	}

	/**
	 * The history rail's unit: runs of edits by one actor with no long pause and
	 * no checkpoint inside them. Derived from {@link listUpdates} metadata, so
	 * this is as cheap as listing and can be recomputed with a different gap at
	 * any time without a migration.
	 */
	listSessions(
		opts: { gap_ms?: number; from?: number; to?: number } = {},
	): EditSession[] {
		return deriveSessions(
			this.listUpdates({ from: opts.from, to: opts.to }),
			this.listCheckpoints(),
			opts.gap_ms ?? this.session_gap_ms,
		);
	}

	/** Every checkpoint on this document, oldest first. */
	listCheckpoints(): Checkpoint[] {
		this.ensureHydrated();
		const snapshot_frontiers = new Set(
			this.sql
				.exec<{ frontier: string }>('SELECT frontier FROM crdt_snapshot')
				.toArray()
				.map((row) => row.frontier),
		);
		return this.sql
			.exec<CheckpointRow>(
				'SELECT * FROM crdt_checkpoint ORDER BY covers_seq ASC, created_at ASC, id ASC',
			)
			.toArray()
			.map((row) => ({
				id: row.id,
				kind: row.kind as CheckpointKind,
				label: row.label,
				actor: row.actor,
				frontier: row.frontier,
				created_at: Number(row.created_at),
				...(snapshot_frontiers.has(row.frontier) ? { snapshot_key: row.frontier } : {}),
			}));
	}

	/** Every snapshot on this document, oldest first. */
	listSnapshots(): SnapshotRef[] {
		this.ensureHydrated();
		return this.sql
			.exec<SnapshotRow>('SELECT * FROM crdt_snapshot ORDER BY covers_seq ASC')
			.toArray()
			.map((row) => ({
				frontier: row.frontier,
				kind: row.kind as 'shallow' | 'full',
				byte_size: Number(row.byte_size),
				covers_seq: Number(row.covers_seq),
				...(row.r2_key ? { r2_key: row.r2_key } : {}),
				created_at: Number(row.created_at),
			}));
	}

	/**
	 * Record a named point in history.
	 *
	 * A checkpoint is a promise: *this exact version stays readable forever, no
	 * matter what compaction does*. {@link compact} enforces that by
	 * materialising a snapshot at the frontier before it discards anything, so
	 * every checkpoint taken is a permanent, if small, storage commitment.
	 *
	 * A snapshot already at this frontier is pinned here. Compaction only
	 * snapshots checkpoints that have none, and it deletes unpinned snapshots
	 * below its boundary, so an unpinned one would be the checkpoint's only
	 * copy and would be thrown away.
	 */
	checkpoint(input: { kind: CheckpointKind; label: string; actor: Actor }): Checkpoint {
		this.ensureHydrated();
		const checkpoint: Checkpoint = {
			id: generateTimestampID(),
			kind: input.kind,
			label: input.label,
			actor: input.actor,
			frontier: this.frontier,
			created_at: Date.now(),
		};
		const covers_seq = this.head_seq;
		this.store.transactionSync(() => {
			this.sql.exec(
				`INSERT INTO crdt_checkpoint (id, kind, label, actor, frontier, covers_seq, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?)`,
				checkpoint.id,
				checkpoint.kind,
				checkpoint.label,
				checkpoint.actor,
				checkpoint.frontier,
				covers_seq,
				checkpoint.created_at,
			);
			this.sql.exec(
				'UPDATE crdt_snapshot SET pinned = 1 WHERE frontier = ?',
				checkpoint.frontier,
			);
		});
		return checkpoint;
	}

	/**
	 * Reconstruct one past version and return it as an importable document blob.
	 *
	 * Three things about the implementation are load-bearing and none of them is
	 * the obvious choice:
	 *
	 * 1. **Replay onto a throwaway document, never `forkAt()`.** `forkAt` is the
	 *    shorter route and is what the API suggests, but it is *not implemented
	 *    on shallow documents* — so it works right up until the first compaction
	 *    and then throws forever.
	 * 2. **Replay only up to the target, then export.** Exporting a document
	 *    that has been `checkout()`-ed exports its whole oplog state, not the
	 *    checked-out state — so "replay everything, check out the past, export"
	 *    silently returns the *present*. The throwaway document's log must
	 *    therefore end at the target.
	 * 3. **A point whose blobs were discarded and which is not a checkpoint is
	 *    reported unreachable**, never approximated with the nearest snapshot.
	 *    Silently serving a neighbouring version as if it were exact is how a
	 *    history feature loses someone's work.
	 */
	async getVersion(frontier: Frontier): Promise<Uint8Array> {
		this.ensureHydrated();
		if (frontier === this.frontier) return exportFull(this.#doc);

		// A snapshot taken at exactly this frontier is both the cheapest answer
		// and, after compaction, the only possible one.
		const exact = this.sql
			.exec<SnapshotRow>('SELECT * FROM crdt_snapshot WHERE frontier = ?', frontier)
			.toArray()[0];
		if (exact) return await this.readSnapshot(exact);

		const seq = this.seqOfFrontier(frontier);
		if (seq === null) {
			throw new DelightError({
				message:
					'That version is no longer reachable — its history was compacted away and it was not a checkpoint.',
				status: 410,
				code: 'frontier_unreachable',
				detail: frontier,
			});
		}
		const replayed = await this.replayTo(seq);
		if (encodeFrontier(replayed.frontiers()) !== frontier) {
			throw new DelightError({
				message:
					'That version is no longer reachable — some of the updates it depends on have been discarded.',
				status: 410,
				code: 'frontier_unreachable',
				detail: frontier,
			});
		}
		return exportFull(replayed);
	}

	/**
	 * The earliest `seq` at which the document stood at `frontier`.
	 *
	 * Earliest rather than latest: an update that arrives out of causal order is
	 * parked as pending and leaves the frontier where it was, so several rows
	 * can carry the same frontier. The first of them is the one whose prefix
	 * actually produces that state.
	 */
	private seqOfFrontier(frontier: Frontier): number | null {
		const checkpoint = this.sql
			.exec<{ covers_seq: number }>(
				'SELECT covers_seq FROM crdt_checkpoint WHERE frontier = ? ORDER BY covers_seq ASC LIMIT 1',
				frontier,
			)
			.toArray()[0];
		if (checkpoint) return Number(checkpoint.covers_seq);
		const update = this.sql
			.exec<{ seq: number }>(
				'SELECT MIN(seq) AS seq FROM crdt_update WHERE frontier = ?',
				frontier,
			)
			.toArray()[0];
		return update?.seq == null ? null : Number(update.seq);
	}

	/** Read a snapshot's bytes from wherever they live. */
	private async readSnapshot(row: SnapshotRow): Promise<Uint8Array> {
		if (row.blob != null) return toBytes(row.blob);
		const bucket = this.crdt_config.r2?.();
		if (!bucket || !row.r2_key) {
			throw new DelightError({
				message:
					'A snapshot was tiered to object storage but no bucket is configured to read it back.',
				status: 500,
				code: 'snapshot_store_missing',
			});
		}
		const object = await bucket.get(row.r2_key);
		if (!object) {
			throw new DelightError({
				message:
					'A snapshot recorded in the document log is missing from object storage.',
				status: 500,
				code: 'snapshot_missing',
				detail: row.r2_key,
			});
		}
		return new Uint8Array(await object.arrayBuffer());
	}

	/**
	 * Build a detached document holding the state after exactly `target_seq`
	 * updates: the newest snapshot at or below the target, then every retained
	 * update above it.
	 *
	 * The returned document's own log ends at the target, which is what makes
	 * exporting it produce the past rather than the present.
	 *
	 * `pending` collects what the replayed document holds as pending at the
	 * target, for a caller that is about to discard the rows behind it.
	 */
	private async replayTo(
		target_seq: number,
		pending: PendingSpans = new Map(),
	): Promise<LoroDoc> {
		const doc = new LoroDoc();
		const snapshot = this.sql
			.exec<SnapshotRow>(
				'SELECT * FROM crdt_snapshot WHERE covers_seq <= ? ORDER BY covers_seq DESC, pinned ASC LIMIT 1',
				target_seq,
			)
			.toArray()[0];
		let from_seq = 0;
		if (snapshot) {
			importTracking(doc, await this.readSnapshot(snapshot), pending);
			from_seq = Number(snapshot.covers_seq);
		}
		if (from_seq < target_seq) {
			const rows = this.sql
				.exec<{ update_blob: unknown }>(
					'SELECT update_blob FROM crdt_update WHERE seq > ? AND seq <= ? ORDER BY seq ASC',
					from_seq,
					target_seq,
				)
				.toArray();
			for (const row of rows) importTracking(doc, toBytes(row.update_blob), pending);
		}
		return doc;
	}

	/**
	 * Make the document equal the version at `frontier` **by writing forward**.
	 *
	 * History is append-only, always: a restore is a new edit that happens to
	 * produce an old state, never a rewrite. That is what makes undoing a
	 * restore just another restore, and it is why invariant 4 ("restore never
	 * removes history") is true by construction rather than by care.
	 *
	 * The generated operations are logged like any other update and returned as
	 * a `restore` checkpoint, so the restore itself is a point in history.
	 *
	 * Limitation worth knowing: this uses Loro's `revertTo`, which needs the
	 * target inside the document's *retained* history. A checkpoint that only
	 * survives as a snapshot after compaction can still be **read**
	 * ({@link getVersion}) but cannot be reverted to here — reconstructing
	 * minimal operations from a detached document is a content-aware diff
	 * (ProseMirror-shaped), and belongs to the editor layer, not to a CRDT
	 * store that knows nothing about the schema inside the document.
	 */
	restore(frontier: Frontier, actor: Actor): Checkpoint {
		this.ensureHydrated();
		let target: Frontiers;
		try {
			target = decodeFrontier(frontier);
		} catch (cause) {
			throw new DelightError({
				message: 'That is not a frontier produced by this package.',
				status: 400,
				code: 'invalid_frontier',
				cause,
			});
		}

		const before = this.#doc.oplogVersion();
		try {
			this.#doc.revertTo(target);
			this.#doc.commit();
		} catch (cause) {
			throw new DelightError({
				message:
					'That version can be read but not restored — the operations it is built from have been compacted away.',
				status: 409,
				code: 'restore_unreachable',
				detail: frontier,
				cause,
			});
		}

		const blob = this.#doc.export({ mode: 'update', from: before });
		if (blob.byteLength > 0) {
			const op_id = `restore:${generateTimestampID()}`;
			// The revert is already in the live document. A row that cannot be
			// stored means memory holds ops a restart would not reproduce, so it
			// drops back to what the log holds, as `applyUpdate` does.
			if (blob.byteLength > MAX_INLINE_BLOB_BYTES) {
				this.rehydrate();
				throw new DelightError({
					message: 'The restore is too large to store.',
					status: 413,
					code: 'update_too_large',
					detail: `${op_id} is ${blob.byteLength} bytes; the limit is ${MAX_INLINE_BLOB_BYTES}.`,
				});
			}
			try {
				this.sql.exec(
					`INSERT INTO crdt_update (op_id, actor, peer_id, update_blob, frontier, byte_size, created_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?)`,
					op_id,
					actor,
					this.#doc.peerIdStr,
					blob,
					encodeFrontier(this.#doc.frontiers()),
					blob.byteLength,
					Date.now(),
				);
			} catch (cause) {
				this.rehydrate();
				throw new DelightError({
					message: 'The restore could not be stored.',
					status: 500,
					code: 'update_not_persisted',
					detail: op_id,
					cause,
				});
			}
		}
		return this.checkpoint({ kind: 'restore', label: 'Restored version', actor });
	}

	/* ---------------------------------------------------------------------- */
	/* Peers — the compaction floor                                           */
	/* ---------------------------------------------------------------------- */

	/**
	 * Record that `peer_key` holds every update up to `acked_seq`.
	 *
	 * This is what stops compaction from destroying a device. `acked_seq` only
	 * ever moves forward: a peer that reconnects with a stale vector must not be
	 * able to *lower* the floor and re-pin history that was already released.
	 */
	notePeer(peer_key: string, acked_seq: number): void {
		this.ensureHydrated();
		this.sql.exec(
			`INSERT INTO crdt_peer (peer_key, acked_seq, seen_at) VALUES (?, ?, ?)
			 ON CONFLICT (peer_key) DO UPDATE SET
			   acked_seq = MAX(crdt_peer.acked_seq, excluded.acked_seq),
			   seen_at = excluded.seen_at`,
			peer_key,
			acked_seq,
			Date.now(),
		);
	}

	/** Stop holding history open for a peer — a device that was explicitly reset or removed. */
	forgetPeer(peer_key: string): void {
		this.ensureHydrated();
		this.sql.exec('DELETE FROM crdt_peer WHERE peer_key = ?', peer_key);
	}

	/** Every peer still inside the floor TTL, oldest acknowledgement first. */
	listPeers(now = Date.now()): PeerRecord[] {
		this.ensureHydrated();
		const ttl = this.crdt_config.peer_floor_ttl_ms ?? DEFAULT_PEER_FLOOR_TTL_MS;
		return this.sql
			.exec<PeerRecord>(
				'SELECT peer_key, acked_seq, seen_at FROM crdt_peer WHERE seen_at > ? ORDER BY acked_seq ASC',
				now - ttl,
			)
			.toArray()
			.map((row) => ({
				peer_key: row.peer_key,
				acked_seq: Number(row.acked_seq),
				seen_at: Number(row.seen_at),
			}));
	}

	/**
	 * The `seq` compaction must not trim past, or `null` when nothing constrains it.
	 *
	 * This is the sharpest edge in the whole design, and the API gives no help
	 * with it. Once history has been trimmed to a shallow start, a peer whose
	 * version predates that start is *unrecoverable in both directions*: it
	 * cannot be caught up (a shallow snapshot silently no-ops when imported into
	 * a document that is behind its start — `import` returns success and changes
	 * nothing) and its own unsent operations can never be accepted, because
	 * their dependencies are gone here too: {@link applyUpdate} refuses them with
	 * 410 `reset_required`, and whatever the device wrote offline is lost when it
	 * resets.
	 *
	 * So retention takes a floor at the least-advanced live peer. "Live" means
	 * seen within `peer_floor_ttl_ms` (30 days by default): a device that has
	 * been dark for longer is presumed gone rather than pinning history for the
	 * rest of the document's life, and when it does reappear {@link syncFor}
	 * tells it to `reset` instead of pretending it can merge.
	 *
	 * A document with no registered peers has no floor. That is the correct
	 * default for a server-authoritative deployment where clients are told to
	 * re-bootstrap — but a deployment with real offline devices **must** call
	 * {@link syncFor} (or {@link notePeer}) so they are known.
	 *
	 * A peer kept back for unsent work moves here as soon as that work has
	 * arrived; see {@link advancePeers}.
	 */
	peerFloor(now = Date.now()): number | null {
		this.ensureHydrated();
		this.advancePeers();
		const peers = this.listPeers(now);
		if (peers.length === 0) return null;
		return peers.reduce((lowest, peer) => Math.min(lowest, peer.acked_seq), Infinity);
	}

	/**
	 * Move every peer whose stored `presented_version` this document now covers
	 * to what that version proves, and clear it. Only `peer_key`'s row when one
	 * is given.
	 *
	 * A peer is kept at its old floor while its version holds ops the server
	 * lacks (see {@link syncFor}). Once those ops are here, the version it
	 * presented proves what it held when it wrote them, so the floor can move
	 * there even if the peer has written more offline since. Waiting for a sync
	 * with nothing unsent instead would never move the floor of a device that
	 * edits offline between every connection.
	 */
	private advancePeers(peer_key?: string): void {
		const own_vv = this.#doc.oplogVersion();
		const rows = this.sql
			.exec<{ peer_key: string; presented_version: unknown }>(
				`SELECT peer_key, presented_version FROM crdt_peer
				 WHERE presented_version IS NOT NULL AND (? IS NULL OR peer_key = ?)`,
				peer_key ?? null,
				peer_key ?? null,
			)
			.toArray();
		for (const row of rows) {
			const presented = VersionVector.decode(toBytes(row.presented_version));
			if (hasOpsBeyond(presented, own_vv)) continue;
			this.sql.exec(
				`UPDATE crdt_peer SET acked_seq = MAX(acked_seq, ?), presented_version = NULL
				 WHERE peer_key = ?`,
				this.seqHeldBy(presented),
				row.peer_key,
			);
		}
	}

	/**
	 * Work out what one peer must be sent to converge with this document, and
	 * record what the peer's own version proves it holds.
	 *
	 * `peer_version` is the peer's encoded Loro version vector, or `null`/empty
	 * for a peer with nothing at all.
	 *
	 * A peer that presents a version is noted at what that version proves,
	 * never at the reply. The reply can be lost with the socket, or the device
	 * can crash before importing it, and a floor at the head it was sent would
	 * let compaction trim history the device still needs to merge its unsent
	 * work. The head counts once a later request from the peer presents a
	 * version that covers it.
	 *
	 * A peer whose version holds ops this document lacks keeps the floor it
	 * already has. Those ops are unsent work, and they depend on wherever the
	 * peer stood when it wrote them, which can be well behind what its version
	 * now proves: a device that was brought to the head and lost the socket
	 * before resending would otherwise be noted at the head, and compaction
	 * would trim the history its work needs. Only a peer with no row yet is
	 * noted at what its version proves. The version is stored with the row, and
	 * the floor moves to what it proves once the server holds every op in it
	 * ({@link advancePeers}), even if by then the peer has more unsent work.
	 *
	 * A peer told to `reset` is noted at the head, like a cold peer. It holds
	 * nothing past the trimmed history, so noting what its version proves
	 * would hold compaction at the start until it accepted the reset.
	 *
	 * A cold peer is noted at the head it is sent. It has no state, so it has
	 * no unsent work: if the bootstrap is lost it still has nothing and simply
	 * bootstraps again, and if it arrives the peer holds exactly that head.
	 * Noting it at 0 instead would let every one-off visitor pin the whole log
	 * for `peer_floor_ttl_ms`.
	 *
	 * The interesting case is the middle one. A shallow (compacted) document
	 * cannot serve an incremental update to a peer that is behind its shallow
	 * start: `export({ mode: 'update', from })` happily returns a blob whose
	 * dependencies were trimmed, and the receiver's `import` reports success and
	 * stays where it was. The check has to be made *here*, by comparing the
	 * peer's vector against `shallowSinceVV()` — nothing downstream can detect
	 * the failure.
	 */
	syncFor(peer_key: string, peer_version: Uint8Array | null): CrdtSyncResult {
		this.ensureHydrated();
		const server_version = toBase64(this.#doc.oplogVersion().encode());

		// A cold peer. Note `.length()`, not `encode().length`: an *empty*
		// version vector still encodes to one byte, so the byte-length test that
		// looks obviously right never fires.
		let peer_vv: VersionVector | null = null;
		if (peer_version && peer_version.byteLength > 0) {
			try {
				const decoded = VersionVector.decode(peer_version);
				if (decoded.length() > 0) peer_vv = decoded;
			} catch (cause) {
				throw new DelightError({
					message: 'The peer sent a version vector this document cannot decode.',
					status: 400,
					code: 'invalid_version_vector',
					cause,
				});
			}
		}
		const own_vv = this.#doc.oplogVersion();
		const reset = peer_vv !== null && !this.canServeIncrementally(peer_vv);
		let acked_seq: number;
		if (!peer_vv || reset) {
			// The head the reply carries is whatever the server's own version
			// holds, measured the same way as a warm peer's. A peer told to reset
			// holds nothing past the trimmed history, so what its version proves
			// would pin compaction at the start until it accepts the reset.
			acked_seq = this.seqHeldBy(own_vv);
			this.notePeerSynced(peer_key, acked_seq);
		} else if (hasOpsBeyond(peer_vv, own_vv)) {
			// Unsent work depends on wherever the peer stood when it wrote it,
			// which can be older than what its version now proves. Its floor
			// stays put until that work arrives.
			acked_seq = this.keepPeer(peer_key, peer_vv);
		} else {
			acked_seq = this.seqHeldBy(peer_vv);
			this.notePeerSynced(peer_key, acked_seq);
		}
		const finish = (
			kind: CrdtSyncResult['kind'],
			payload: Uint8Array,
		): CrdtSyncResult => ({
			kind,
			payload,
			server_version,
			frontier: this.frontier,
			acked_seq,
		});

		if (!peer_vv) return finish('bootstrap', exportFull(this.#doc));

		if (!reset) {
			return finish('update', this.#doc.export({ mode: 'update', from: peer_vv }));
		}
		// The peer holds state that predates the retained history. Anything it
		// has not already sent is lost; the caller must surface that.
		return finish('reset', exportFull(this.#doc));
	}

	/** {@link notePeer} for a peer with nothing unsent: no version is held for it any more. */
	private notePeerSynced(peer_key: string, acked_seq: number): void {
		this.notePeer(peer_key, acked_seq);
		this.sql.exec(
			'UPDATE crdt_peer SET presented_version = NULL WHERE peer_key = ?',
			peer_key,
		);
	}

	/**
	 * For a peer with unsent work: refresh `seen_at`, leave `acked_seq` where
	 * it is (or record what `peer_vv` proves if it has no row yet), and store
	 * `peer_vv` as its `presented_version`. Returns the `acked_seq` the row
	 * holds.
	 *
	 * A version stored by an earlier sync is credited first if the server now
	 * covers it, since the new one replaces it.
	 */
	private keepPeer(peer_key: string, peer_vv: VersionVector): number {
		this.advancePeers(peer_key);
		const row = this.sql
			.exec<{ acked_seq: number }>(
				`INSERT INTO crdt_peer (peer_key, acked_seq, seen_at, presented_version) VALUES (?, ?, ?, ?)
				 ON CONFLICT (peer_key) DO UPDATE SET
				   seen_at = excluded.seen_at,
				   presented_version = excluded.presented_version
				 RETURNING acked_seq`,
				peer_key,
				this.seqHeldBy(peer_vv),
				Date.now(),
				peer_vv.encode(),
			)
			.one();
		return Number(row.acked_seq);
	}

	/**
	 * The highest `seq` whose state `peer_vv` provably holds, or 0.
	 *
	 * A row's `frontier` is the document after it, so a peer holding every op
	 * in that frontier holds every update at or below the row, and that only
	 * grows with `seq`: a binary search over the log finds the last such row.
	 * Rows a compaction deleted are vouched for by the snapshots that replaced
	 * them, which record a frontier and a `covers_seq` the same way.
	 */
	private seqHeldBy(peer_vv: VersionVector): number {
		const holds = (frontier: Frontier) =>
			decodeFrontier(frontier).every((id) => (peer_vv.get(id.peer) ?? 0) > id.counter);

		let held = 0;
		for (const row of this.sql
			.exec<{ covers_seq: number; frontier: string }>(
				'SELECT covers_seq, frontier FROM crdt_snapshot ORDER BY covers_seq DESC',
			)
			.toArray()) {
			if (holds(row.frontier)) {
				held = Number(row.covers_seq);
				break;
			}
		}

		const head = this.sql
			.exec<{ seq: number; frontier: string }>(
				'SELECT seq, frontier FROM crdt_update ORDER BY seq DESC LIMIT 1',
			)
			.toArray()[0];
		if (!head || Number(head.seq) <= held) return held;
		// The usual case: a peer that is up to date.
		if (holds(head.frontier)) return Number(head.seq);

		let low = held + 1;
		let high = Number(head.seq) - 1;
		while (low <= high) {
			const mid = Math.floor((low + high) / 2);
			// The first row at or after `mid`: `seq` can have gaps.
			const row = this.sql
				.exec<{ seq: number; frontier: string }>(
					'SELECT seq, frontier FROM crdt_update WHERE seq >= ? AND seq <= ? ORDER BY seq ASC LIMIT 1',
					mid,
					high,
				)
				.toArray()[0];
			if (row && holds(row.frontier)) {
				held = Number(row.seq);
				low = held + 1;
			} else {
				high = mid - 1;
			}
		}
		return held;
	}

	/**
	 * Whether an incremental update from `peer_version` is actually applicable —
	 * i.e. this document still holds every operation the peer is missing.
	 */
	canServeIncrementally(peer_version: VersionVector): boolean {
		const shallow_since = this.doc.shallowSinceVV();
		if (shallow_since.length() === 0) return true;
		const order = shallow_since.compare(peer_version);
		// `compare` returns undefined for concurrent vectors — which here means
		// the peer has ops we trimmed away, so it cannot be served.
		return order === -1 || order === 0;
	}

	/* ---------------------------------------------------------------------- */
	/* Snapshots & compaction                                                 */
	/* ---------------------------------------------------------------------- */

	/**
	 * Write a snapshot of the document as it stands now.
	 *
	 * `full` carries history and can bootstrap anyone; `shallow` carries only
	 * the state and is roughly 40% smaller (85KB vs 159KB on a 20k-word
	 * document, measured) because on a real document the history, not the text,
	 * is the bulk of a snapshot.
	 *
	 * Refused with 409 `pending_updates` while the document holds an update
	 * whose dependencies have not arrived: the snapshot would not carry it, and
	 * a restart that starts from the snapshot would lose it.
	 *
	 * The blob is imported into a fresh document and checked against the live
	 * one before it is stored. A `shallow` blob that does not rebuild the
	 * document (Loro's shallow export of a frontier with several heads often
	 * does not) is replaced by a full one, and the returned `kind` says so. If
	 * no blob passes, nothing is stored and the call throws 500
	 * `snapshot_unverified`.
	 */
	async snapshot(kind: 'shallow' | 'full'): Promise<SnapshotRef> {
		this.ensureHydrated();
		if (this.#pending.size > 0) {
			throw new DelightError({
				message:
					'The document holds updates whose dependencies have not arrived yet, and a snapshot now would drop them.',
				status: 409,
				code: 'pending_updates',
			});
		}
		const proven = exportProven(this.#doc, kind);
		if (!proven) {
			throw new DelightError({
				message:
					'No snapshot of the document could be shown to rebuild it, so none was stored.',
				status: 500,
				code: 'snapshot_unverified',
			});
		}
		const prepared = await this.prepareSnapshot({
			frontier: this.frontier,
			kind: proven.kind,
			covers_seq: this.head_seq,
			pinned: false,
			blob: proven.blob,
		});
		this.writeSnapshot(prepared, Date.now());
		return {
			frontier: prepared.frontier,
			kind: prepared.kind,
			byte_size: prepared.byte_size,
			covers_seq: prepared.covers_seq,
			...(prepared.r2_key ? { r2_key: prepared.r2_key } : {}),
			created_at: Date.now(),
		};
	}

	/** Tier a snapshot blob to R2 if it is large and a bucket is configured. */
	private async prepareSnapshot(input: {
		frontier: Frontier;
		kind: 'shallow' | 'full';
		covers_seq: number;
		pinned: boolean;
		blob: Uint8Array;
		/** Never offload this one — hydration must be able to read it synchronously. */
		keep_inline?: boolean;
	}): Promise<PreparedSnapshot> {
		const inline_max =
			this.crdt_config.inline_snapshot_max_bytes ?? DEFAULT_INLINE_SNAPSHOT_MAX_BYTES;
		const bucket = this.crdt_config.r2?.();
		const base = {
			frontier: input.frontier,
			kind: input.kind,
			covers_seq: input.covers_seq,
			pinned: input.pinned,
			byte_size: input.blob.byteLength,
		};
		if (input.keep_inline || !bucket || input.blob.byteLength <= inline_max) {
			return { ...base, blob: input.blob, r2_key: null };
		}
		const prefix = this.crdt_config.snapshot_key_prefix ?? 'snapshots/';
		const r2_key = `${prefix}${this.ctx.id.toString()}/${encodeURIComponent(input.frontier)}.loro`;
		await bucket.put(r2_key, input.blob);
		return { ...base, blob: null, r2_key };
	}

	/**
	 * Insert a prepared snapshot. On a frontier already snapshotted the row
	 * mostly stays as it is: the same frontier holds the same state, so
	 * re-writing it would be pure churn. Two things still change. A snapshot
	 * that was incidental and is now a checkpoint's lifeline gains its pin. And
	 * inline bytes fill a row whose bytes are only in R2: the boundary snapshot
	 * must stay inline because hydration reads it synchronously, and a
	 * checkpoint or `snapshot()` at the same frontier may have sent it to R2
	 * first. `kind` and `byte_size` follow the bytes that are read.
	 *
	 * `covers_seq` takes the lower of the two. Two rows of the log can share a
	 * frontier (an update resent under a new `op_id`), and a row claiming to
	 * cover a `seq` the compaction kept would be refused by hydration, which
	 * would then start from nothing.
	 *
	 * `replace_bytes` is for the compaction boundary: its inline bytes replace
	 * whatever the row held, because they are the bytes proven to rebuild the
	 * document together with the rows the compaction keeps, and hydration reads
	 * the inline bytes.
	 */
	private writeSnapshot(
		prepared: PreparedSnapshot,
		now: number,
		replace_bytes = false,
	): void {
		const take_new = replace_bytes
			? 'excluded.blob IS NOT NULL'
			: 'crdt_snapshot.blob IS NULL AND excluded.blob IS NOT NULL';
		this.sql.exec(
			`INSERT INTO crdt_snapshot (frontier, kind, r2_key, blob, byte_size, covers_seq, pinned, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT (frontier) DO UPDATE SET
			   pinned = MAX(crdt_snapshot.pinned, excluded.pinned),
			   covers_seq = MIN(crdt_snapshot.covers_seq, excluded.covers_seq),
			   blob = CASE WHEN ${take_new} THEN excluded.blob ELSE crdt_snapshot.blob END,
			   kind = CASE WHEN ${take_new} THEN excluded.kind ELSE crdt_snapshot.kind END,
			   byte_size = CASE WHEN ${take_new}
			     THEN excluded.byte_size ELSE crdt_snapshot.byte_size END`,
			prepared.frontier,
			prepared.kind,
			prepared.r2_key,
			prepared.blob,
			prepared.byte_size,
			prepared.covers_seq,
			prepared.pinned ? 1 : 0,
			now,
		);
	}

	/**
	 * Trim the op log, keeping every promise the document has made.
	 *
	 * The order of operations is the whole design:
	 *
	 * 1. Decide a **boundary** — the head of the log, pulled back to the
	 *    {@link peerFloor} if a live peer has not caught up. Never trim past a
	 *    peer that may still hold unsynced operations.
	 * 2. For every checkpoint at or before the boundary with no snapshot at its
	 *    exact frontier, replay to that checkpoint and snapshot it, **pinned**.
	 *    This happens before a single blob is deleted, which is what makes
	 *    invariant 3 ("every checkpoint stays checkoutable forever") true. A
	 *    checkpoint that already has a snapshot gets that snapshot pinned
	 *    instead, so step 4 cannot delete it.
	 * 3. Snapshot the boundary itself.
	 * 4. Delete the update blobs at or below the boundary, and any unpinned
	 *    snapshot the boundary supersedes.
	 *
	 * Steps 2–4 run in one `transactionSync`. If the result would be *larger*
	 * than what it replaced — which really happens: a 9-op document with one
	 * checkpoint measured 871B → 1188B, because a mandatory checkpoint snapshot
	 * costs more than the handful of blobs it stands in for — the transaction is
	 * rolled back and the run reports `would_not_shrink`. Invariant 7 is only
	 * true at or above the threshold, and this is how it is *made* true rather
	 * than assumed.
	 *
	 * A run is skipped with `pending_updates` while the live document, or the
	 * state at the boundary, holds an update whose dependencies have not
	 * arrived: the boundary snapshot would not carry it, and its row would be
	 * deleted. `force` does not override this.
	 *
	 * Nothing is deleted until its replacement is proven. Every snapshot blob is
	 * imported into a fresh document and compared with the state it stands for
	 * (same frontier, same value) before the transaction, and a shallow blob
	 * that fails is replaced by a full one (see {@link exportProven}). The
	 * boundary snapshot must also take every row the run keeps and come out as
	 * the live document with nothing pending; that rebuilt document then
	 * becomes the live one, so nothing is rebuilt after the commit. A run that
	 * cannot prove a snapshot skips with `snapshot_unverified`, as does one
	 * whose rows or snapshots changed under it while it waited on R2.
	 *
	 * One run at a time: a call made while a run is in progress gets that run's
	 * promise. Two runs would capture the head separately, and the slower one
	 * would rebuild the document from rows the faster one had already deleted.
	 *
	 * @param options.force Run regardless of threshold and shrinkage. For tests
	 * and for an explicit "compact now" action; the daily alarm should not use it.
	 */
	compact(options: { force?: boolean } = {}): Promise<CompactionResult> {
		this.#compaction ??= this.compactOnce(options).finally(() => {
			this.#compaction = null;
		});
		return this.#compaction;
	}

	/** One compaction run. See {@link compact}. */
	private async compactOnce(options: { force?: boolean }): Promise<CompactionResult> {
		this.ensureHydrated();
		const now = Date.now();
		const bytes_before = this.storageStats().total_bytes;
		const head = this.head_seq;
		const floor = this.peerFloor(now);
		const skip = (skipped_reason: CompactionSkipReason): CompactionResult => ({
			skipped: true,
			skipped_reason,
			snapshots_written: 0,
			updates_discarded: 0,
			bytes_before,
			bytes_after: bytes_before,
			boundary_seq: 0,
			peer_floor_seq: floor,
		});

		// An empty log, not `head === 0`: after a compaction that trimmed every
		// row the head stays at its boundary, and there is still nothing to do.
		if (this.sql.exec('SELECT 1 FROM crdt_update LIMIT 1').toArray().length === 0) {
			return skip('nothing_to_do');
		}
		if ((this.crdt_config.retention?.() ?? 'default') === 'forever' && !options.force) {
			return skip('retention_forever');
		}
		const threshold =
			this.crdt_config.compact_threshold_bytes ?? DEFAULT_COMPACT_THRESHOLD_BYTES;
		if (this.sumUpdateBytes() < threshold && !options.force)
			return skip('below_threshold');
		// The boundary snapshot would not carry a pending update, and the delete
		// would take its row, so it would be gone when its dependency arrived.
		if (this.#pending.size > 0) return skip('pending_updates');

		const boundary_seq = floor === null ? head : Math.min(head, floor);
		const countRowsAtOrBelow = () =>
			Number(
				this.sql
					.exec<{ count: number }>(
						'SELECT COUNT(*) AS count FROM crdt_update WHERE seq <= ?',
						boundary_seq,
					)
					.one().count,
			);
		const countSnapshotsAbove = () =>
			Number(
				this.sql
					.exec<{ count: number }>(
						'SELECT COUNT(*) AS count FROM crdt_snapshot WHERE covers_seq > ?',
						boundary_seq,
					)
					.one().count,
			);
		const discardable = countRowsAtOrBelow();
		if (discardable === 0) return skip(floor === null ? 'nothing_to_do' : 'peer_floor');
		const snapshots_above = countSnapshotsAbove();

		/* Phase A — produce every blob. Async, because tiering to R2 is. */
		// A boundary behind the head is replayed, and that state can hold an
		// update as pending even though the live document has since applied it.
		const boundary_pending: PendingSpans = new Map();
		const boundary_doc =
			boundary_seq === head
				? this.#doc
				: await this.replayTo(boundary_seq, boundary_pending);
		if (boundary_pending.size > 0) return skip('pending_updates');
		const boundary_frontier = encodeFrontier(boundary_doc.frontiers());
		// Proven before the next await: a boundary at the head is the live
		// document, which moves as soon as another update arrives.
		let replayed_seq = boundary_seq;
		const boundary = exportProven(boundary_doc, 'shallow', (rebuilt, pending) => {
			const last_seq = this.replayKept(rebuilt, pending, boundary_seq);
			if (last_seq === null) return false;
			replayed_seq = last_seq;
			return true;
		});
		if (!boundary) return skip('snapshot_unverified');
		// The boundary snapshot has to stay inline (see below), and a row cannot
		// hold it. Checked first so a run that cannot finish uploads nothing.
		if (boundary.blob.byteLength > MAX_INLINE_BLOB_BYTES)
			return skip('snapshot_too_large');

		const prepared: PreparedSnapshot[] = [];
		const snapshotted = new Set(
			this.sql
				.exec<{ frontier: string }>('SELECT frontier FROM crdt_snapshot')
				.toArray()
				.map((row) => row.frontier),
		);
		for (const checkpoint of this.listCheckpoints()) {
			if (snapshotted.has(checkpoint.frontier)) continue;
			const seq = this.seqOfFrontier(checkpoint.frontier);
			if (seq === null || seq > boundary_seq) continue;
			const replayed = await this.replayTo(seq);
			// Already unreachable (an earlier run trimmed past it); nothing to save.
			if (encodeFrontier(replayed.frontiers()) !== checkpoint.frontier) continue;
			const proven = exportProven(replayed, 'shallow');
			if (!proven) return skip('snapshot_unverified');
			const checkpoint_snapshot = await this.prepareSnapshot({
				frontier: checkpoint.frontier,
				kind: proven.kind,
				covers_seq: seq,
				pinned: true,
				blob: proven.blob,
			});
			// Left inline because no bucket is configured, and too large for a row.
			if (
				checkpoint_snapshot.blob &&
				checkpoint_snapshot.blob.byteLength > MAX_INLINE_BLOB_BYTES
			) {
				return skip('snapshot_too_large');
			}
			prepared.push(checkpoint_snapshot);
			snapshotted.add(checkpoint.frontier);
		}

		const boundary_snapshot = await this.prepareSnapshot({
			frontier: boundary_frontier,
			kind: boundary.kind,
			covers_seq: boundary_seq,
			pinned: false,
			blob: boundary.blob,
			// Hydration reads the newest snapshot synchronously, so the one it
			// will reach for must never be behind an await.
			keep_inline: true,
		});

		/* Phase B — one transaction: write, delete, verify it shrank. */
		// Rows at or below the boundary only disappear, and a snapshot past it
		// only appears, when something else wrote while this run waited (another
		// compaction, or a `snapshot()`). What was proven may then no longer
		// describe what is stored, so the run leaves it to the next one.
		if (
			countRowsAtOrBelow() !== discardable ||
			countSnapshotsAbove() !== snapshots_above
		) {
			return skip('snapshot_unverified');
		}
		// Updates that arrived during the awaits are kept too, so they must
		// rebuild onto the proven document as well.
		if (this.replayKept(boundary.doc, new Map(), replayed_seq) === null) {
			return skip('snapshot_unverified');
		}
		let result: CompactionResult;
		try {
			result = this.store.transactionSync(() => {
				for (const snapshot of prepared) this.writeSnapshot(snapshot, now);
				this.writeSnapshot(boundary_snapshot, now, true);
				// The pass above skipped checkpoints that already had a snapshot.
				// Pinning it keeps the delete below from taking the only copy, and
				// repairs a snapshot left unpinned when its checkpoint was taken.
				this.sql.exec(
					`UPDATE crdt_snapshot SET pinned = 1
					 WHERE pinned = 0 AND frontier IN (
					   SELECT frontier FROM crdt_checkpoint WHERE covers_seq <= ?
					 )`,
					boundary_seq,
				);
				this.sql.exec('DELETE FROM crdt_update WHERE seq <= ?', boundary_seq);
				this.sql.exec(
					'DELETE FROM crdt_snapshot WHERE pinned = 0 AND covers_seq < ? AND frontier <> ?',
					boundary_seq,
					boundary_frontier,
				);
				const bytes_after = this.storageStats().total_bytes;
				if (bytes_after > bytes_before && !options.force) throw ROLLBACK;
				return {
					skipped: false,
					snapshots_written: prepared.length + 1,
					updates_discarded: discardable,
					bytes_before,
					bytes_after,
					boundary_seq,
					peer_floor_seq: floor,
				} satisfies CompactionResult;
			});
		} catch (error) {
			if (error === ROLLBACK) return skip('would_not_shrink');
			throw error;
		}

		/* Adopt the compacted state, so the shallow code paths are exercised
		   immediately rather than only after the next Durable Object restart.
		   It was proven equal to the live document with nothing pending. */
		this.#doc = boundary.doc;
		this.#pending = new Map();
		return result;
	}

	/**
	 * Import every row above `after_seq` into `doc`, and check that the result
	 * is the live document: same frontier, same value, nothing pending.
	 * Returns the last `seq` imported (`after_seq` if none), or `null` when the
	 * rows do not rebuild the live document.
	 */
	private replayKept(
		doc: LoroDoc,
		pending: PendingSpans,
		after_seq: number,
	): number | null {
		let last_seq = after_seq;
		try {
			for (const row of this.sql
				.exec<{ seq: number; update_blob: unknown }>(
					'SELECT seq, update_blob FROM crdt_update WHERE seq > ? ORDER BY seq ASC',
					after_seq,
				)
				.toArray()) {
				importTracking(doc, toBytes(row.update_blob), pending);
				last_seq = Number(row.seq);
			}
		} catch {
			return null;
		}
		if (pending.size > 0) return null;
		if (encodeFrontier(doc.frontiers()) !== encodeFrontier(this.#doc.frontiers()))
			return null;
		return sameValue(doc.toJSON(), this.#doc.toJSON()) ? last_seq : null;
	}

	/* ---------------------------------------------------------------------- */
	/* Projection                                                             */
	/* ---------------------------------------------------------------------- */

	/**
	 * Run `config.project` against the current document, at most once per
	 * frontier.
	 *
	 * Idempotence is enforced here rather than trusted to the projector: a
	 * projection fans out to a search index, link rows and an R2 mirror, and
	 * "re-running it at the same version is free" is much easier to guarantee
	 * with one recorded frontier than in four downstream systems.
	 *
	 * Scheduling is the caller's: this class has no opinion about how long the
	 * debounce is, and running a projection inside `applyUpdate` would put a
	 * markdown serialization on every keystroke.
	 */
	async runProjection(options: { force?: boolean } = {}): Promise<boolean> {
		this.ensureHydrated();
		const project = this.crdt_config.project;
		if (!project) return false;
		const frontier = this.frontier;
		if (!options.force && this.meta('last_projection_frontier') === frontier)
			return false;
		await project(this.#doc, frontier);
		this.setMeta('last_projection_frontier', frontier);
		this.setMeta('last_projection_at', String(Date.now()));
		return true;
	}

	/** Read one `doc_meta` value. */
	meta(key: string): string | null {
		this.ensureHydrated();
		const row = this.sql
			.exec<{ value: string }>('SELECT value FROM doc_meta WHERE key = ?', key)
			.toArray()[0];
		return row?.value ?? null;
	}

	/** Write one `doc_meta` value. */
	setMeta(key: string, value: string): void {
		this.ensureHydrated();
		this.sql.exec(
			`INSERT INTO doc_meta (key, value) VALUES (?, ?)
			 ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
			key,
			value,
		);
	}
}

/**
 * Which Loro peer produced an update blob.
 *
 * Read from the blob's own header rather than inferred from the frontier: an
 * update that arrives out of causal order does not move the frontier at all, so
 * the frontier cannot identify it. Best-effort — a blob this fails on will
 * still be logged, just without attribution.
 */
function peerOf(blob: Uint8Array): string {
	try {
		const meta = decodeImportBlobMeta(blob, false);
		for (const peer of meta.partialEndVersionVector.toJSON().keys()) return String(peer);
	} catch {
		/* not fatal — see above */
	}
	return '';
}
