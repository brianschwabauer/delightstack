import { expose, type RpcEndpoint } from './database.rpc.js';
import {
	idbGet,
	idbPut,
	idbDelete,
	idbDeleteByPrefix,
	idbBatch,
	idbPutIfPresent,
	deleteDatabase,
	databaseChannelName,
	SIBLING_DELETE_TIMEOUT_MS,
	type SyncMeta,
	type CachedEntity,
} from './database.idb.js';
import { DelightError, generateTimestampID } from '@delightstack/utilities';
import {
	Outbox,
	OUTBOX_STORE,
	FAILED_STORE,
	type FailedOperation,
	type OutboxRow,
	type OutboxScheduler,
	type OutboxSnapshot,
	type SendResult,
} from './database.outbox.js';
import { IdbSearchEngine, requiresServer } from '../search/client/engine.js';
import {
	defineClientType,
	docIndexName,
	docIndexShapeMatches,
	IdbSearchStore,
	openSearchDatabase,
	DOCS_STORE,
	SEARCH_STORE_NAMES,
	type ClientSearchType,
	type DocIndexPath,
	type DocWrite,
	type ExtraStoreOp,
} from '../search/client/idb_store.js';
import type {
	SearchableType,
	SearchQuery,
	SearchQueryResults,
} from '../search/core/types.js';
import type { WhereSchema } from '../search/core/where.js';
import { type SearchQueryInput, encodeSearchQuery } from '../search-query.js';

/** What {@link DatabaseWorker.sync} resolves with. */
export interface SyncResult {
	/** Every client-mode entity finished its sync this run. */
	caught_up: boolean;
}

/** Inline sync response type to avoid importing server module in worker context. */
interface SyncEntityResult {
	config?: Record<string, unknown>;
	config_version: number;
	deleted: (string | number)[];
	created: Record<string, unknown>[];
	updated: Record<string, unknown>[];
	start_updated_at: number;
	end_updated_at: number;
	first_updated_at: number;
	last_updated_at: number;
	/** The total number of rows in this entity's table on the server. */
	total_count?: number;
	/**
	 * The server withheld the page because `total_count` exceeded the request's
	 * `defer_over` — no rows shipped, no cursor advanced.
	 */
	deferred?: true;
	/**
	 * The server refused this entity type outright (a permission decision).
	 * Nothing shipped, and re-asking cannot change the answer.
	 */
	denied?: true;
}

interface SyncResponse {
	start_updated_at: number;
	end_updated_at: number;
	first_updated_at: number;
	last_updated_at: number;
	entity: Record<string, SyncEntityResult | undefined>;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WorkerInitConfig {
	/** Serializable search configs extracted from table definitions */
	tables: Record<
		string,
		{
			index_schema: Record<string, unknown>;
			/**
			 * Dot-paths carried into the sparse document without being indexed.
			 * Absent from `index_schema` by design — see the field tiers in the
			 * README — so the optimistic projection has to be told about them.
			 */
			carried_fields?: string[];
			/**
			 * Fields declared `.derived()`. Their values exist only in the
			 * server's sparse projection (sync pages and pushes carry it), never
			 * in a full entity (`GET`/`POST`/`PATCH` answers), so reindexing a
			 * row from a full entity keeps the indexed values of these.
			 */
			derived_fields?: string[];
			/**
			 * Dot-paths declared `.serverOnly()`. Pruned from
			 * `index_schema` before it reaches here, so the worker is told about
			 * them separately — it needs the names to route a query that mentions
			 * one, and to say which field forced the trip.
			 */
			server_indexed_fields?: string[];
			/** Per-field `.searchable({ weight, max_tokens })` options. */
			search_options?: Record<string, { weight?: number; max_tokens?: number }>;
			primary_key: string;
			primary_key_type?: 'string' | 'number';
		}
	>;
	/** Per-entity overrides */
	entities?: Record<
		string,
		{
			search_mode?: 'client' | 'server';
			cache?: boolean;
			/** Per-entity sync ceiling; overrides the global `max_synced_docs`. */
			max_synced_docs?: number | false;
		}
	>;
	/** IndexedDB database name */
	db_name: string;
	/**
	 * Backfill ceiling: an entity whose server table holds more rows than this
	 * is not mirrored locally — its backfill is deferred (count-only sync
	 * probes) and its queries answer from the server. `false` disables the
	 * ceiling. Defaults to 50 000. Entities explicitly forced
	 * `search_mode: 'client'` ignore this default (an explicit per-entity
	 * `max_synced_docs` still applies to them).
	 */
	max_synced_docs?: number | false;
	/** Injectable IDB factory (tests). Defaults to the worker's `indexedDB`. */
	idb_factory?: IDBFactory;
	/**
	 * Queue every mutation durably before attempting the network.
	 *
	 * Off by default: it changes what a mutation *means*. With it on, a write
	 * resolves as soon as it is queued and optimistically applied — not when the
	 * server has confirmed it — and `create` returns a locally-projected entity
	 * rather than the server's row.
	 */
	offline?: boolean;
	/**
	 * Headers sent on every request the worker makes (see
	 * `DatabaseClientConfig.headers`). Every `init()` replaces them — tabs on
	 * the same database share the worker, and the last one to init wins.
	 */
	headers?: Record<string, string>;
	/**
	 * Injectable clock/timer/jitter for the outbox (tests). Like
	 * {@link WorkerInitConfig.idb_factory}, this never crosses the worker RPC
	 * boundary — it exists for the in-process worker the test suite drives.
	 */
	outbox_scheduler?: OutboxScheduler;
}

/** A transferable DelightError parsed from a failed API response body. */
async function transferableFromResponse(response: Response, fallback_message: string) {
	const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
	return DelightError.transferable({
		message: (body.message as string) || fallback_message,
		status: response.status,
		code: body.code as string | undefined,
		detail: body.detail as string | undefined,
	});
}

export interface WorkerSearchResult {
	hits: {
		id: string;
		document: Record<string, unknown>;
		score: number;
		highlights?: Record<string, { text: string; ranges: [number, number][] }>;
	}[];
	count: number;
	/** Which side answered this result — the live routing decision, per result. */
	mode: 'client' | 'server';
	/**
	 * The client-issued query sequence token this result answers (echoed from
	 * `subscribe`/`updateSubscription`). The client discards a result whose
	 * token is older than the newest one it has already applied, so a slow
	 * query can never overwrite a newer one's results.
	 */
	token?: number;
	/**
	 * Set when the query failed. `hits`/`count` are then placeholders — the
	 * client keeps its last-known-good results displayed and surfaces this
	 * through its error state instead of blanking the list.
	 */
	error?: { message: string; status: number; code?: string; detail?: string };
}

interface EntitySyncState {
	/** `'server'` only when the app forced it — never an automatic downgrade. */
	search_mode: 'client' | 'server';
	config_version: number;
	last_synced_at: number;
	start_updated_at: number | undefined;
	end_updated_at: number | undefined;
	synced: boolean;
	cache_enabled: boolean;
	/** The resolved backfill ceiling; `undefined` means no ceiling. */
	max_synced_docs: number | undefined;
	/**
	 * The server declined the backfill because the table exceeds
	 * `max_synced_docs`. Re-probed (count-only, cheap) on every sync run, so it
	 * clears by itself when the table shrinks or the ceiling is raised.
	 */
	deferred: boolean;
	/**
	 * The server refused to sync this entity type. Unlike `deferred` it is NOT
	 * re-probed: a permission answer cannot change without a new request
	 * context, so the type is dropped from every later sync request and its
	 * queries route to the server. Persisted, so a reload does not re-attempt
	 * the backfill; the sign-out wipe is what clears it.
	 */
	denied: boolean;
	/** Documents per step of a sync page, once a step of this table has been timed. */
	sync_step?: number;
	/** The server's last reported total row count for this entity's table. */
	server_total: number | undefined;
	primary_key: string;
	/** The flattened `dot.path → type` schema the client search engine works from. */
	schema: WhereSchema;
	/** The `docs` indexes this type's schema asks for. */
	index_paths: DocIndexPath[];
	/** Dot-paths projected into the sparse document but never indexed. */
	carried_fields: string[];
	/** See {@link WorkerInitConfig.tables}' `derived_fields`. */
	derived_fields: string[];
	/** The registered search config (primary key, text fields). */
	client_type: ClientSearchType;
}

type SearchSubscriber = {
	id: string;
	entity_type: string;
	query: SearchQueryInput;
	/** The sequence token of the query currently stored (echoed in results). */
	query_token: number;
	callback: (result: WorkerSearchResult) => void;
	/**
	 * The name of the Web Lock the subscribing client holds for its lifetime.
	 * The dead-tab sweep drops the subscriber once that lock is gone.
	 */
	client_id?: string;
	/**
	 * Liveness probe, used where there is no lock to check. A call into a
	 * closed port never settles (SharedWorker ports have no close event), but
	 * neither does one into a tab that is only paused, so a ping that rejects
	 * drops the subscriber at once and one left unanswered drops it only after
	 * {@link SUBSCRIBER_MISSED_PINGS_MAX} sweeps in a row.
	 */
	ping?: () => unknown;
	/** Sweeps in a row whose ping went unanswered; any answer resets it. */
	missed_pings?: number;
};

/**
 * Entities whose server state changed in a way main-thread readers cannot
 * see on their own: a sync page, a rolled-back offline write, a landed
 * offline echo. The client bumps each id's version so `db.get` readers
 * refetch (the worker has already dropped the stale cache row).
 */
export interface EntityChangeBatch {
	entity_type: string;
	ids: (string | number)[];
}

/** A main-thread listener registered over the worker RPC, checked by the dead-tab sweep. */
type PortListener<Callback> = {
	id: string;
	callback: Callback;
	/** See {@link SearchSubscriber.client_id}. */
	client_id?: string;
	/** See {@link SearchSubscriber.ping}. Listeners with neither are never swept. */
	ping?: () => unknown;
	/** See {@link SearchSubscriber.missed_pings}. */
	missed_pings?: number;
};

type OutboxListener = PortListener<(snapshot: OutboxSnapshot) => void> & {
	on_failed?: (operation: FailedOperation) => void;
};

/** Cache entries fresher than this are not background-refreshed (ms) */
const REFRESH_STALE_MS = 30_000;

/**
 * The default backfill ceiling (`max_synced_docs`). Above this many rows, a
 * table is not mirrored into the client index — the download and the index
 * build both stop being worth it, and the server answers instead.
 */
const DEFAULT_MAX_SYNCED_DOCS = 50_000;

/**
 * How long a server-search result may answer an identical subscription query
 * again. Deliberately short: it exists to absorb rapid query oscillation
 * (typing, then backspacing to a term already answered) — and it only guards
 * against changes this worker never heard about, because any known change
 * bumps the entity's cache generation and invalidates everything at once.
 */
const SERVER_SEARCH_CACHE_TTL_MS = 10_000;

/** Max cached server-search results (LRU). */
const SERVER_SEARCH_CACHE_MAX = 50;

/** How often the subscriber liveness sweep runs (only while subscribers exist). */
const SUBSCRIBER_SWEEP_MS = 60_000;

/** How long the sweep waits on a subscriber's ping before counting it unanswered. */
const SUBSCRIBER_PING_TIMEOUT_MS = 5_000;

/**
 * Without Web Locks, how many sweeps in a row a subscriber's ping may go
 * unanswered before it is dropped (about five minutes). A closed tab's port
 * never answers and never rejects, so without this it would stay forever.
 */
const SUBSCRIBER_MISSED_PINGS_MAX = 5;

/**
 * How long a delete is remembered, so a sync page or push that was already in
 * flight when the row was deleted cannot put it back.
 */
const TOMBSTONE_TTL_MS = 5 * 60_000;

/** Upper bound on remembered deletes; the oldest are forgotten first. */
const TOMBSTONE_MAX = 10_000;

/** The legacy index blob store, dropped on the first search-store upgrade. */
const LEGACY_SEARCH_INDEX_STORE = 'search_index';

/** The worker-owned stores that live in the same database as the search stores. */
const WORKER_STORES = [
	{ name: 'entities' },
	{ name: 'sync_meta' },
	// The outbox's key IS the drain order, and IndexedDB's per-store generator
	// is the only counter that survives a worker restart without a clock.
	{ name: OUTBOX_STORE, key_path: 'seq', auto_increment: true },
	{ name: FAILED_STORE, key_path: 'op_id' },
] as const;

// ---------------------------------------------------------------------------
// Schema helpers
// ---------------------------------------------------------------------------

/** Every declared type the flattener recognizes as a leaf. */
function isSearchableType(value: unknown): value is SearchableType {
	if (typeof value !== 'string') return false;
	return (
		value === 'string' ||
		value === 'number' ||
		value === 'boolean' ||
		value === 'enum' ||
		value === 'geopoint' ||
		value === 'string[]' ||
		value === 'number[]' ||
		value === 'boolean[]' ||
		value === 'enum[]' ||
		value.startsWith('vector[')
	);
}

/**
 * Flatten the nested table schema into the engine's `dot.path → type` map.
 *
 * The same derivation `search/server/table_config.ts` does for the server
 * driver, duplicated here rather than imported so the worker bundle never pulls
 * in the server engine. `{ address: { city: 'string' } }` becomes
 * `{ 'address.city': 'string' }` — and `toSparse` builds genuinely nested
 * objects for exactly those paths, which is what makes the `docs` index
 * keyPath `sparse_doc.address.city` resolve. Derived fields are top-level field
 * names, so they are ordinary top-level keys in the synced document.
 */
function flattenSearchSchema(schema: unknown, prefix = ''): WhereSchema {
	const flat: WhereSchema = {};
	if (!schema || typeof schema !== 'object') return flat;
	for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
		const path = prefix ? `${prefix}.${key}` : key;
		if (isSearchableType(value)) {
			flat[path] = value;
			continue;
		}
		Object.assign(flat, flattenSearchSchema(value, path));
	}
	return flat;
}

/** Whether a declared type's values can be IDB index keys at all. */
function isIndexableType(type: SearchableType): boolean {
	return (
		type === 'string' ||
		type === 'string[]' ||
		type === 'number' ||
		type === 'number[]' ||
		type === 'enum' ||
		type === 'enum[]'
	);
}

/** Whether a declared type holds a list of values (a `multiEntry` index). */
function isArrayType(type: SearchableType): boolean {
	return type === 'string[]' || type === 'number[]' || type === 'enum[]';
}

/**
 * The `docs` indexes a schema deserves: every string/number/enum path, with
 * `multiEntry` on the array ones. Booleans get none (not valid IDB keys), and
 * neither do geopoints or vectors. An index is only ever a candidate-range
 * optimization — `core/where` decides membership either way — so a missing one
 * costs a scan, never a wrong answer.
 */
function indexPathsFor(schema: WhereSchema): DocIndexPath[] {
	return Object.keys(schema)
		.filter((path) => isIndexableType(schema[path]))
		.sort()
		.map((path) => ({ path, multi_entry: isArrayType(schema[path]) }));
}

/**
 * JSON.stringify with object keys sorted at every depth, so two structurally
 * equal queries produce one string regardless of property insertion order.
 * Used to coalesce identical subscriber queries into a single execution.
 */
function stableStringify(value: unknown): string {
	if (Array.isArray(value)) {
		return `[${value.map(stableStringify).join(',')}]`;
	}
	if (value && typeof value === 'object') {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
		return `{${entries.join(',')}}`;
	}
	return JSON.stringify(value) ?? 'null';
}

/** Read a `dot.path` off a document. */
function readPath(doc: Record<string, unknown>, path: string): unknown {
	let current: unknown = doc;
	for (const segment of path.split('.')) {
		if (!current || typeof current !== 'object' || Array.isArray(current))
			return undefined;
		current = (current as Record<string, unknown>)[segment];
	}
	return current;
}

/** Write a `dot.path` into a document, creating the intermediate objects. */
function writePath(doc: Record<string, unknown>, path: string, value: unknown): void {
	const segments = path.split('.');
	let container = doc;
	for (let index = 0; index < segments.length - 1; index++) {
		const next = container[segments[index]];
		if (!next || typeof next !== 'object' || Array.isArray(next)) {
			const created: Record<string, unknown> = {};
			container[segments[index]] = created;
			container = created;
		} else {
			container = next as Record<string, unknown>;
		}
	}
	container[segments[segments.length - 1]] = value;
}

/**
 * The local stand-in for the server's `toSparse` — the *optimistic* projection.
 *
 * Synced documents are indexed verbatim (§7.0: the wire is the projection). A
 * document that originates in this tab — a create/update response, a websocket
 * event carrying the full entity, a local patch — has no sparse form yet, so it
 * is reshaped the same way `toSparse` does: keep exactly the declared searchable
 * paths, drop null/undefined, keep every value **as it is** (no type guarding —
 * a mistyped value can only mis-tokenize, never throw). Derived fields cannot
 * be computed here: `#indexEntity` keeps the values already indexed, and the
 * server's sparse projection (a sync page, a push) brings new ones; after a
 * write response that kept any, it starts that sync itself.
 */
function toSparseLike(
	schema: WhereSchema,
	entity: Record<string, unknown>,
	carried_fields: readonly string[] = [],
): Record<string, unknown> {
	const sparse: Record<string, unknown> = {};
	// Indexed paths come from the schema; carried paths are deliberately absent
	// from it, so they are walked separately. Mirrors `toSparse()` on the server.
	for (const path of [...Object.keys(schema), ...carried_fields]) {
		const value = readPath(entity, path);
		if (value === null || value === undefined) continue;
		writePath(sparse, path, value);
	}
	return sparse;
}

/** The 400 an unknown entity type earns, encoded to survive the worker RPC. */
function unknownEntityType(entity_type: string): DelightError {
	return DelightError.transferable({
		message: `Unknown entity type: ${entity_type}`,
		status: 400,
		code: 'unknown_entity_type',
	});
}

/**
 * The worker switched to another `db_name` while this call was in flight. The
 * call's work was abandoned rather than written into the new scope's database.
 */
function scopeChanged(): DelightError {
	return DelightError.transferable({
		message: 'The database scope changed while the operation was in flight',
		status: 409,
		code: 'scope_changed',
	});
}

/**
 * Apply an update patch to a row locally the way the server's update merges it
 * into the stored row: plain objects merge key by key, arrays and binary values
 * replace, `null` clears the field and `undefined` leaves it alone. Without
 * this, a nested partial patch (what `EntityState.save()` sends) would replace
 * the whole nested object in the local copy. Returns a new object; neither
 * argument is mutated.
 */
function mergePatch(current: unknown, next: unknown): unknown {
	if (next === undefined) return current;
	if (
		typeof current !== 'object' ||
		current === null ||
		Array.isArray(current) ||
		typeof next !== 'object' ||
		Array.isArray(next) ||
		next === null ||
		current instanceof ArrayBuffer ||
		ArrayBuffer.isView(current) ||
		next instanceof ArrayBuffer ||
		ArrayBuffer.isView(next)
	) {
		return next;
	}
	const merged: Record<string, unknown> = { ...(current as Record<string, unknown>) };
	for (const [key, value] of Object.entries(next)) {
		// An own `__proto__` key (from JSON) would reassign the prototype.
		if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
		merged[key] = mergePatch(merged[key], value);
	}
	return merged;
}

/** {@link mergePatch} for a whole row. */
function mergeRow(
	current: Record<string, unknown> | undefined,
	patch: Record<string, unknown>,
): Record<string, unknown> {
	return mergePatch(current ?? {}, patch) as Record<string, unknown>;
}

/** A server can ask for any delay; past this the outbox retries anyway. */
const MAX_RETRY_AFTER_MS = 5 * 60_000;

/**
 * The delay a `Retry-After` header asks for, in ms — delta-seconds or an
 * HTTP date, clamped to {@link MAX_RETRY_AFTER_MS}. `undefined` when absent or
 * unparseable.
 */
function retryAfterMs(response: Response): number | undefined {
	const header = response.headers.get('Retry-After');
	if (!header) return undefined;
	const seconds = Number(header);
	if (Number.isFinite(seconds))
		return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, seconds * 1000));
	const at = Date.parse(header);
	return Number.isNaN(at)
		? undefined
		: Math.min(MAX_RETRY_AFTER_MS, Math.max(0, at - Date.now()));
}

/** The `updated_at` a document carries, if it carries a usable one. */
function updatedAtOf(
	doc: Record<string, unknown> | undefined | null,
): number | undefined {
	const value = doc?.updated_at;
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * How long one step of a sync page should hold the database, in ms. A closed
 * tab costs the next open about as much; each step also has a fixed cost (some
 * 50 ms), so shorter ones make the whole copy slower.
 */
const SYNC_STEP_MS = 300;
/** Documents in a table's first step, before any of its steps has been timed. */
const SYNC_STEP_START = 100;
const SYNC_STEP_MIN = 25;
const SYNC_STEP_MAX = 1000;

/**
 * How many documents the next step takes, from how long the last one took. A
 * document can be five index rows or five hundred, and a phone writes them many
 * times slower than a desktop, so the count is measured rather than chosen.
 */
function nextSyncStep(count: number, elapsed_ms: number): number {
	const fitting = Math.round((count * SYNC_STEP_MS) / Math.max(1, elapsed_ms));
	// At most double: one fast step of small documents says little about the next.
	return Math.max(SYNC_STEP_MIN, Math.min(SYNC_STEP_MAX, count * 2, fitting));
}

/**
 * A sync page's documents in the order the page walked them: newest first when
 * `descending`, oldest first otherwise. The wire splits them into created and
 * updated, which loses it. `ordered` is false when a document has no
 * `updated_at`, and then no place inside the page can be named.
 */
function inTimelineOrder(
	docs: Record<string, unknown>[],
	descending: boolean,
): { docs: Record<string, unknown>[]; ordered: boolean } {
	if (docs.some((doc) => updatedAtOf(doc) === undefined)) return { docs, ordered: false };
	const direction = descending ? -1 : 1;
	return {
		docs: docs.sort(
			(a, b) => direction * ((updatedAtOf(a) as number) - (updatedAtOf(b) as number)),
		),
		ordered: true,
	};
}

/**
 * The timestamp that `docs` (in timeline order) has reached after its first
 * `count` documents: the last one with no document still to come. `undefined`
 * when they all share the timestamp of the next one.
 */
function lastWholeTimestamp(
	docs: Record<string, unknown>[],
	count: number,
): number | undefined {
	const upcoming = updatedAtOf(docs[count]);
	for (let index = count - 1; index >= 0; index--) {
		const at = updatedAtOf(docs[index]);
		if (at !== upcoming) return at;
	}
	return undefined;
}

/**
 * The names of every Web Lock held or waited for in this origin, or `null`
 * where Web Locks is unavailable (or the query fails).
 */
async function heldLockNames(): Promise<Set<string> | null> {
	const locks =
		typeof navigator !== 'undefined'
			? (navigator as { locks?: LockManager }).locks
			: undefined;
	if (!locks) return null;
	try {
		const snapshot = await locks.query();
		const names = new Set<string>();
		for (const lock of [...(snapshot.held ?? []), ...(snapshot.pending ?? [])]) {
			if (lock.name !== undefined) names.add(lock.name);
		}
		return names;
	} catch {
		return null;
	}
}

/** A structured-cloneable error payload for a subscription callback. */
function searchErrorPayload(error: unknown): NonNullable<WorkerSearchResult['error']> {
	// A transferable error carries a JSON envelope as its message; decode it so
	// the payload's message is the human one, not the envelope.
	const decoded = DelightError.fromWorker(error) ?? DelightError.from(error);
	return {
		message: decoded.message,
		status: decoded.status,
		...(decoded.code ? { code: decoded.code } : {}),
		...(decoded.detail ? { detail: decoded.detail } : {}),
	};
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

export class DatabaseWorker {
	#db: IDBDatabase | null = null;
	#entities: Record<string, EntitySyncState> = {};
	#tables: WorkerInitConfig['tables'] = {};
	#search_subscribers: SearchSubscriber[] = [];
	#subscriber_counter = 0;
	/**
	 * The liveness-sweep interval. Running only while subscribers exist, so an
	 * otherwise-idle worker holds no live timer.
	 */
	#liveness_timer: ReturnType<typeof setInterval> | null = null;
	#pending_notify = new Set<string>();
	#notify_scheduled = false;
	#pending_refreshes = new Set<string>();
	/**
	 * Mutations being applied locally that the outbox does not hold yet, oldest
	 * first. The optimistic row is on screen a few reads before its operation is
	 * queued, and a server answer landing in between has to respect it too.
	 */
	#applying = new Set<OutboxRow>();
	#db_name: string | undefined;
	#sync_in_flight: Promise<SyncResult> | null = null;
	/** The IndexedDB postings store — the whole client search index (§7.6). */
	#store: IdbSearchStore | null = null;
	/** Entity types the app explicitly marked client-side (§7.6 rule 2). */
	#forced_client = new Set<string>();
	/** The async driver over {@link #store}. */
	#engine: IdbSearchEngine | null = null;
	#idb_factory: IDBFactory | undefined;
	/**
	 * IndexedDB could not be opened at all (private browsing, storage blocked).
	 * The worker then runs in server-only mode: reads via server search,
	 * writes via the server, no local index or cache.
	 */
	#idb_unavailable = false;
	/**
	 * An upgrade in flight: the old connection is closed and the new one is not
	 * open yet, so `#db`, `#store` and `#engine` are null. {@link #ensureStore}
	 * waits for it.
	 */
	#reconciling: Promise<void> | null = null;
	/** Single-flight guard for the lazy post-`versionchange` reopen. */
	#reopen_promise: Promise<void> | null = null;
	/** When the last lazy reopen failed — throttles retry loops. */
	#reopen_failed_at = 0;
	/**
	 * Server-search result cache: `entity_type?query-string` → result. Read
	 * only by subscription paths (never one-shot `list` or a manual refresh),
	 * TTL-bounded, and generation-busted per entity on every known change.
	 */
	#server_search_cache = new Map<
		string,
		{ result: WorkerSearchResult; at: number; generation: number }
	>();
	/** Per-entity cache generation; bumped whenever the entity's data changes. */
	#server_search_generation = new Map<string, number>();
	/**
	 * Sign-out wipe in progress / completed. While set, subscriber
	 * notifications are suppressed, in-flight sync loops bail at their next
	 * checkpoint, and the lazy reopen never resurrects the deleted database.
	 * Cleared by the next `init()` (fresh sign-in).
	 */
	#wiped = false;
	/** Cross-worker invalidation channel (dedicated-Worker fallback, §7.6). */
	#channel: BroadcastChannel | null = null;
	/**
	 * Bumped on every `db_name` switch (and on wipe/destroy). Every async path
	 * captures it on entry and re-checks it after each await: a mismatch means
	 * `#db`, `#store` and `#entities` now belong to another scope, and the call
	 * abandons its work instead of writing one org's rows into another's
	 * database.
	 */
	#scope = 0;
	/** The scope the in-flight sync belongs to. */
	#sync_scope = 0;
	/** The entity types the in-flight sync runs; `undefined` for all of them. */
	#sync_types: readonly string[] | undefined;
	/** Main-thread listeners for {@link EntityChangeBatch}es. */
	#entity_listeners: PortListener<(changes: EntityChangeBatch[]) => void>[] = [];
	#listener_counter = 0;
	/**
	 * Recent deletes, `type/id` → the deleted row's last known `updated_at`
	 * (or the wall clock when it was never indexed) and when it was recorded.
	 * A write no newer than its tombstone is a stale echo of the deleted row.
	 */
	#tombstones = new Map<string, { updated_at: number; at: number }>();
	/** Identifies this worker instance on {@link #channel}. */
	readonly #instance_id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
	/** Sent on every request (`WorkerInitConfig.headers`); replaced by each `init()`. */
	#headers: Record<string, string> = {};

	/**
	 * Every request the worker makes goes through here, so none of them misses
	 * the configured headers. Per-request headers win over configured ones,
	 * whatever the case of their names.
	 */
	#request(
		path: string,
		init?: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> },
	): Promise<Response> {
		const configured = Object.entries(this.#headers);
		if (configured.length === 0) return init ? fetch(path, init) : fetch(path);
		const headers = new Headers(init?.headers);
		for (const [name, value] of configured) {
			if (!headers.has(name)) headers.set(name, value);
		}
		return fetch(path, { ...init, headers });
	}

	// -----------------------------------------------------------------------
	// Lifecycle
	// -----------------------------------------------------------------------

	async init(config: WorkerInitConfig): Promise<void> {
		// A fresh init un-wipes: after a sign-out wipe, the next sign-in
		// re-initializes and the worker must come back to life normally.
		this.#wiped = false;
		// Before the early return below: a tab joining a running worker (or a
		// client re-initializing) brings the headers its requests need now.
		this.#headers = { ...config.headers };

		// A SharedWorker is initialized by EVERY connecting tab. Re-running init
		// for the same database would discard in-memory sync state (and any
		// un-persisted cursor state) while another tab's sync loop is mid-flight.
		// A server-only worker (IDB unavailable) is initialized too — retrying
		// the open on every connecting tab buys nothing.
		if (
			(this.#db || this.#reconciling || this.#idb_unavailable) &&
			this.#db_name === config.db_name
		) {
			// A client initializing (a tab opening, a sign-in) may carry a new
			// session: lift a 401 pause and try the queue again.
			void this.#outbox?.resume();
			return;
		}

		// Switching scope (different db_name): tear down the previous state
		// cleanly. This applies to ALL tabs sharing the worker — a scope switch
		// (e.g. changing orgs) is a global decision, not a per-tab one.
		if (this.#db_name !== undefined && this.#db_name !== config.db_name) {
			// Synchronously, before any await: from here on every in-flight path
			// of the old scope sees the mismatch at its next checkpoint.
			this.#scope++;
			// Subscribers and listeners registered against the old scope would be
			// answered from the new one. A client's outbox and entity-change
			// listeners re-register in its `init()`, and the client restarts
			// its live list handles once that `init()` completes.
			this.#search_subscribers = [];
			this.#outbox_listeners = [];
			this.#entity_listeners = [];
			this.#stopLivenessSweep();
			this.#pending_notify.clear();
			this.#tombstones.clear();
			// A queue drain of the old scope must not keep sending the old rows.
			this.#outbox?.stop();
			this.#outbox = null;
		}
		if (this.#db || this.#reconciling) {
			this.#db?.close();
			this.#db = null;
			this.#store = null;
			this.#engine = null;
			this.#entities = {};
			this.#pending_refreshes.clear();
			this.#server_search_cache.clear();
			this.#server_search_generation.clear();
		}
		this.#idb_unavailable = false;

		// A `.serverOnly()` path is indexed in the Durable
		// Object and never put on the wire, so the client index must not declare
		// it: a field the sync payload can never deliver would make every local
		// document look like it is missing one. Pruned once, here, so everything
		// downstream reads an `index_schema` that matches what actually arrives.
		this.#tables = Object.fromEntries(
			Object.entries(config.tables).map(([name, table]) => [
				name,
				table.server_indexed_fields?.length
					? {
							...table,
							index_schema: withoutPaths(table.index_schema, table.server_indexed_fields),
						}
					: table,
			]),
		);
		this.#forced_client = new Set(
			Object.entries(config.entities ?? {})
				.filter(([, overrides]) => overrides?.search_mode === 'client')
				.map(([entity_type]) => entity_type),
		);
		this.#idb_factory = config.idb_factory;
		this.#db_name = config.db_name;

		// The search stores live in the SAME database as `entities`/`sync_meta`,
		// so an index write and the sync cursor that accounts for it can commit in
		// one transaction (§7.6). Opening it needs the persisted `config_version`s
		// (they decide the IDB version), and those live inside it — so open at
		// whatever version exists, read the metas, then upgrade if needed.
		//
		// When IndexedDB itself is unavailable (private browsing, storage
		// blocked, a permanently blocked upgrade) the worker must still come up:
		// every entity is registered regardless, `#routesToClient` answers false
		// with no engine, so reads go to server search and writes to the server —
		// degraded, never dead.
		try {
			this.#db = await openSearchDatabase({
				name: config.db_name,
				extra_stores: WORKER_STORES,
				factory: this.#idb_factory,
			});
			this.#attachVersionChange(this.#db);
		} catch (error) {
			this.#idb_unavailable = true;
			console.error(
				'[database] IndexedDB is unavailable — continuing in server-only mode (no local search index or entity cache)',
				error,
			);
		}

		this.#openChannel(config.db_name);

		// Initialize per-entity state
		for (const [entity_type, table] of Object.entries(config.tables)) {
			const overrides = config.entities?.[entity_type];
			const forced_mode = overrides?.search_mode;

			// The backfill ceiling, resolved: an explicit per-entity value always
			// wins (false = no ceiling); otherwise a forced-'client' entity is
			// exempt (the app asserted local-first for it); otherwise the global
			// config, defaulting to DEFAULT_MAX_SYNCED_DOCS.
			const explicit_ceiling = overrides?.max_synced_docs;
			const global_ceiling = config.max_synced_docs;
			const max_synced_docs =
				explicit_ceiling !== undefined
					? explicit_ceiling === false
						? undefined
						: explicit_ceiling
					: forced_mode === 'client'
						? undefined
						: global_ceiling === false
							? undefined
							: (global_ceiling ?? DEFAULT_MAX_SYNCED_DOCS);

			// Load persisted sync meta
			const meta = this.#db
				? await idbGet<SyncMeta>(this.#db, 'sync_meta', entity_type).catch(
						() => undefined,
					)
				: undefined;

			const schema = flattenSearchSchema(table.index_schema);
			this.#entities[entity_type] = {
				carried_fields: table.carried_fields ?? [],
				derived_fields: table.derived_fields ?? [],
				search_mode: forced_mode ?? meta?.search_mode ?? 'client',
				config_version: meta?.config_version ?? 0,
				last_synced_at: meta?.last_synced_at ?? 0,
				start_updated_at: meta?.start_updated_at,
				end_updated_at: meta?.end_updated_at,
				synced: false,
				cache_enabled: overrides?.cache !== false,
				max_synced_docs,
				// Deferral is a live decision, re-probed on every sync run; the
				// persisted total just carries the last known answer across reloads.
				deferred:
					max_synced_docs !== undefined &&
					meta?.server_total !== undefined &&
					meta.server_total > max_synced_docs,
				// Denial IS restored: re-asking would only earn the same refusal,
				// and a re-attempted backfill is exactly what it forbids.
				denied: meta?.denied === true,
				server_total: meta?.server_total,
				primary_key: table.primary_key,
				schema,
				index_paths: indexPathsFor(schema),
				client_type: defineClientType({
					entity_type,
					schema,
					primary_key: table.primary_key,
					primary_key_type: table.primary_key_type,
					field_options: table.search_options,
				}),
			};
		}

		await this.#reconcileSearchDatabase();

		// After the reconcile, because that is what guarantees the two stores
		// exist (a database created before the outbox existed is upgraded there).
		if (config.offline) {
			const outbox_scope = this.#scope;
			this.#outbox ??= new Outbox({
				// The connection, or the reopen that will replace it: a
				// `config_version` bump from the server reopens the database one
				// version up, and a fresh device's first sync brings one in while
				// its first create is in flight. Nothing once the scope has moved
				// on — the connection then is another database's, and its `seq`s
				// name other rows.
				getDatabase: () =>
					outbox_scope === this.#scope
						? (this.#db ?? this.#reconciling ?? this.#reopen_promise ?? null)
						: null,
				send: (row) => this.#sendQueued(row),
				onChange: (snapshot) => this.#publishOutbox(snapshot),
				onFailed: (operation) => {
					void this.#undoRejected(operation);
					this.#publishFailed(operation);
				},
				scheduler: config.outbox_scheduler,
			});
			await this.#outbox.hydrate();
			this.#outbox.start();
			this.#attachOnlineListener();
			// A reload with a non-empty queue must not wait for the 30s tick. An
			// `init()` also lifts a 401 pause (it may follow a sign-in).
			void this.#outbox.resume();
		}

		// Sync is NOT awaited here — the main thread controls sync lifecycle
	}

	// -----------------------------------------------------------------------
	// Offline outbox
	// -----------------------------------------------------------------------

	/** The durable mutation queue, or `null` when `offline` was not enabled. */
	#outbox: Outbox | null = null;
	/** One per connected client (port); dead ports are dropped by the sweep. */
	#outbox_listeners: OutboxListener[] = [];
	#online_listener_attached = false;

	/** Whether mutations are queued rather than sent straight through. */
	get offline_enabled(): boolean {
		return this.#outbox !== null;
	}

	/**
	 * Register a main thread's reactive mirror. Every connected client gets its
	 * own listener (a SharedWorker serves many tabs), so the result carries an
	 * id for {@link unsubscribeOutbox}. The callbacks stay on the main thread
	 * (the worker RPC invokes them there); the current snapshot comes back
	 * immediately so a late subscriber (a tab that connected to an
	 * already-running SharedWorker) is not blank until the next change.
	 * `ping` and `client_id` are what the dead-tab sweep checks (see
	 * {@link subscribe}).
	 */
	async subscribeOutbox(
		on_change: (snapshot: OutboxSnapshot) => void,
		on_failed?: (operation: FailedOperation) => void,
		ping?: () => unknown,
		client_id?: string,
	): Promise<{ id: string; snapshot: OutboxSnapshot | undefined }> {
		const id = `outbox_${++this.#listener_counter}`;
		this.#outbox_listeners.push({ id, callback: on_change, on_failed, ping, client_id });
		this.#startLivenessSweep();
		return { id, snapshot: this.#outbox?.snapshot() };
	}

	async unsubscribeOutbox(id: string): Promise<void> {
		this.#outbox_listeners = this.#outbox_listeners.filter((l) => l.id !== id);
	}

	#publishOutbox(snapshot: OutboxSnapshot): void {
		if (this.#wiped) return;
		for (const listener of this.#outbox_listeners) {
			try {
				listener.callback(snapshot);
			} catch {
				// A callback into a closed tab must never break a drain; the
				// dead-tab sweep removes it.
			}
		}
	}

	#publishFailed(operation: FailedOperation): void {
		if (this.#wiped) return;
		for (const listener of this.#outbox_listeners) {
			try {
				listener.on_failed?.(operation);
			} catch {
				// A dead proxy: see #publishOutbox.
			}
		}
	}

	/**
	 * Register a main thread for {@link EntityChangeBatch}es — the ids whose
	 * cached row the worker dropped because the server's state moved on.
	 */
	async subscribeEntityChanges(
		callback: (changes: EntityChangeBatch[]) => void,
		ping?: () => unknown,
		client_id?: string,
	): Promise<string> {
		const id = `entity_${++this.#listener_counter}`;
		if (this.#wiped) return id;
		this.#entity_listeners.push({ id, callback, ping, client_id });
		this.#startLivenessSweep();
		return id;
	}

	async unsubscribeEntityChanges(id: string): Promise<void> {
		this.#entity_listeners = this.#entity_listeners.filter((l) => l.id !== id);
	}

	#publishEntityChanges(changes: EntityChangeBatch[]): void {
		if (this.#wiped) return;
		const batch = changes.filter((change) => change.ids.length > 0);
		if (batch.length === 0) return;
		for (const listener of this.#entity_listeners) {
			try {
				listener.callback(batch);
			} catch {
				// see #publishOutbox
			}
		}
	}

	outboxSnapshot(): OutboxSnapshot | undefined {
		return this.#outbox?.snapshot();
	}

	/**
	 * Ask the queue to drain now — reconnect, app foreground, a manual retry.
	 * An explicit request also lifts a 401 pause: it is the app (or the
	 * user coming back) saying the session may be good again.
	 */
	async drainOutbox(): Promise<void> {
		await this.#outbox?.resume();
	}

	/**
	 * The network is back: send the queue now, without waiting out a backoff
	 * it earned while offline. Called from the worker's own `online` event and
	 * by each tab's, because a SharedWorker does not always get the event
	 * itself. Both may fire for one reconnect; the drain is single-flight.
	 */
	async retryOutboxNow(): Promise<void> {
		await this.#outbox?.retryNow();
	}

	async retryFailed(op_id: string): Promise<boolean> {
		return (await this.#outbox?.retryFailed(op_id)) ?? false;
	}

	async discardFailed(op_id: string): Promise<boolean> {
		return (await this.#outbox?.discardFailed(op_id)) ?? false;
	}

	/**
	 * Send on reconnect. Workers get `online`/`offline` on their global scope,
	 * though not always (a SharedWorker under Chrome's offline emulation sees
	 * `navigator.onLine` flip and no event), so each tab tells the worker too.
	 */
	#attachOnlineListener(): void {
		if (this.#online_listener_attached) return;
		const scope = globalThis as unknown as {
			addEventListener?: (type: string, listener: () => void) => void;
		};
		if (typeof scope.addEventListener !== 'function') return;
		scope.addEventListener('online', () => {
			void this.retryOutboxNow();
		});
		this.#online_listener_attached = true;
	}

	/**
	 * One send attempt for a queued mutation.
	 *
	 * The `op_id` rides in a header rather than the body: the body is the
	 * entity, and every byte of it goes through the table's schema on the
	 * server. This is the only place the outbox touches the network.
	 */
	async #sendQueued(row: OutboxRow): Promise<SendResult> {
		const scope = this.#scope;
		const base = `/api/${row.entity_type}`;
		const headers: Record<string, string> = { 'Operation-ID': row.op_id };
		let response: Response;
		try {
			if (row.operation === 'create') {
				response = await this.#request(base, {
					method: 'POST',
					headers: { ...headers, 'Content-Type': 'application/json' },
					body: JSON.stringify(row.patch ?? {}),
				});
			} else if (row.operation === 'update') {
				response = await this.#request(`${base}/${row.id}`, {
					method: 'PATCH',
					headers: { ...headers, 'Content-Type': 'application/json' },
					body: JSON.stringify(row.patch ?? {}),
				});
			} else {
				response = await this.#request(`${base}/${row.id}`, {
					method: 'DELETE',
					headers,
				});
			}
		} catch {
			// A network-level failure (offline, DNS, aborted) — always retryable.
			return { ok: false, retry: true };
		}

		if (response.ok) {
			if (row.operation === 'delete') return { ok: true };
			const entity = (await response.json().catch(() => undefined)) as
				| Record<string, unknown>
				| undefined;
			// The row landed on the server either way; only the local echo is
			// skipped when the worker has moved to another scope meanwhile.
			if (entity && scope === this.#scope) {
				await this.#applyServerEcho(row, entity, scope);
			}
			return { ok: true, entity };
		}

		// A delete whose row is already gone has achieved its purpose. Without
		// this a replayed delete whose op-log entry aged out — or one the server
		// route 404s before dedupe can answer — would sit in `failed` forever
		// describing a state that already holds.
		if (row.operation === 'delete' && response.status === 404) return { ok: true };

		// The session, not the mutation: an expired login. Hold the queue rather
		// than throw away edits the user is entitled to make once they sign back
		// in. A 403 is not treated this way: it can mean "this row is not yours",
		// which no sign-in fixes, and pausing on it would block every later write.
		if (response.status === 401) {
			return { ok: false, retry: false, paused: 'auth', status: response.status };
		}

		// Request Timeout, Too Early, Too Many Requests: 4xx by number, but they
		// describe the moment, not the mutation — the same request can succeed
		// later.
		if (response.status === 408 || response.status === 425 || response.status === 429) {
			return { ok: false, retry: true, retry_after_ms: retryAfterMs(response) };
		}

		if (response.status >= 400 && response.status < 500) {
			const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
			return {
				ok: false,
				retry: false,
				error: {
					message:
						(body.message as string) ||
						`${row.operation} ${row.entity_type}/${row.id} was rejected`,
					status: response.status,
					code: body.code as string | undefined,
				},
			};
		}
		return { ok: false, retry: true };
	}

	/**
	 * Replace the optimistic projection of a landed mutation with the server's
	 * row, and the mutations made to that row since on top of it: the server has
	 * not heard of those, so its row alone would undo them until they land.
	 */
	async #applyServerEcho(
		landed: OutboxRow,
		server_row: Record<string, unknown>,
		scope: number,
	): Promise<void> {
		const { entity_type } = landed;
		const state = this.#entities[entity_type];
		if (!state) return;
		const id = server_row[state.primary_key] as string | number;
		const entity = await this.#withPending(entity_type, id, server_row, landed.op_id);
		// Deleted here since: the delete already took the row off this device.
		if (!entity || scope !== this.#scope) return;
		if (this.#acceptsLocalWrites(entity_type)) {
			const applied = await this.#indexEntity(entity_type, entity, true);
			if (scope !== this.#scope) return;
			if (!applied) this.#recoverDroppedIndexWrite(entity_type, entity);
			this.#notifySubscribers([entity_type]);
		}
		if (this.#cachesEntities(entity_type) && this.#db) {
			await idbPut(this.#db, 'entities', `${entity_type}/${id}`, {
				entity_type,
				id,
				data: entity,
				updated_at: Date.now(),
			} satisfies CachedEntity);
			if (scope !== this.#scope) return;
		}
		// The optimistic projection `db.get` readers hold is now superseded by
		// the server's row (defaults, derived fields, the real `created_at`).
		this.#publishEntityChanges([{ entity_type, ids: [id] }]);
	}

	/**
	 * Undo the optimistic effect of a queued mutation the server refused for
	 * good. A rejected create's row never existed; a rejected update or delete
	 * left the local copy describing a state the server never reached — so the
	 * server's row is fetched back into the index (or the row removed when the
	 * server no longer has it). The cached entity is dropped either way, and
	 * list and `db.get` readers are told.
	 *
	 * Best effort: a refetch that fails on the network leaves the index as it
	 * is, and the next sync settles the row.
	 */
	async #undoRejected(operation: FailedOperation): Promise<void> {
		const scope = this.#scope;
		const { entity_type, id } = operation;
		const state = this.#entities[entity_type];
		if (!state || this.#wiped) return;
		try {
			if (state.cache_enabled && this.#db) {
				await idbDelete(this.#db, 'entities', `${entity_type}/${id}`);
				if (scope !== this.#scope) return;
			}
			if (operation.operation === 'create') {
				await this.#removeFromIndex(entity_type, id);
			} else {
				const response = await this.#request(`/api/${entity_type}/${id}`);
				if (scope !== this.#scope) return;
				if (response.status === 404) {
					await this.#removeFromIndex(entity_type, id);
				} else if (response.ok) {
					const row = (await response.json()) as Record<string, unknown>;
					if (scope !== this.#scope) return;
					if (this.#acceptsLocalWrites(entity_type)) {
						await this.#indexEntity(entity_type, row);
					}
				} else {
					return;
				}
			}
		} catch (error) {
			console.error(`[database] could not roll back ${entity_type}/${id}`, error);
			return;
		}
		if (scope !== this.#scope) return;
		this.#notifySubscribers([entity_type]);
		this.#publishEntityChanges([{ entity_type, ids: [id] }]);
	}

	/**
	 * A write just succeeded with the session's credentials, so a 401 pause on
	 * the outbox no longer describes reality. Reads do not count: an app whose
	 * reads are public would otherwise resume (and be refused again) on every
	 * read.
	 */
	#authenticated(): void {
		if (this.#outbox?.paused) void this.#outbox.resume();
	}

	/**
	 * Re-apply queued mutations on top of freshly synced documents.
	 *
	 * A `sync()` pull answers with the server's state, which by definition has
	 * not seen anything still sitting in the outbox. Committing that page
	 * verbatim makes an offline edit visibly flicker away and come back when the
	 * queue eventually drains — and, for a delete, makes the row reappear. The
	 * outbox is the newer truth for exactly the rows it names, so it is layered
	 * back on after every commit.
	 */
	async #reapplyPending(entity_types: readonly string[], scope: number): Promise<void> {
		if (!this.#outbox || entity_types.length === 0) return;
		const rows = await this.#outbox.pending(entity_types);
		if (rows.length === 0 || scope !== this.#scope) return;
		const touched = new Set<string>();
		for (const row of rows) {
			if (scope !== this.#scope) return;
			if (!this.#acceptsLocalWrites(row.entity_type)) continue;
			const state = this.#entities[row.entity_type];
			if (!state) continue;
			if (row.operation === 'delete') {
				await this.#removeFromIndex(row.entity_type, row.id);
				touched.add(row.entity_type);
				continue;
			}
			const current = await this.#indexedDocument(row.entity_type, row.id);
			if (scope !== this.#scope) return;
			const merged =
				row.operation === 'create'
					? {
							...current,
							...row.patch,
							[state.primary_key]: row.id,
							created_at: row.created_at,
							updated_at: row.created_at,
						}
					: mergeRow({ [state.primary_key]: row.id, ...current }, row.patch ?? {});
			await this.#indexEntity(row.entity_type, merged);
			touched.add(row.entity_type);
		}
		if (scope !== this.#scope) return;
		if (touched.size > 0) this.#notifySubscribers([...touched]);
	}

	/**
	 * Bring the database up to the version the current `config_version`s and
	 * index declarations ask for, and (re)build the store + driver over it.
	 *
	 * The version is `1 + Σ config_version` (§7.6: derived from `config_version`,
	 * so a schema change re-creates the indexes through the machinery that already
	 * handles config bumps). Two things can still ask for an upgrade at an
	 * unchanged sum — a database created before this design (no search stores, a
	 * leftover `search_index` blob store) and a code deploy that changes a table's
	 * indexable paths — so the declared indexes are compared against the live ones
	 * and an upgrade is forced on any mismatch.
	 */
	async #reconcileSearchDatabase(): Promise<void> {
		const reconciling = this.#upgradeSearchDatabase();
		this.#reconciling = reconciling;
		try {
			await reconciling;
		} finally {
			// A scope switch may have started its own in the meantime.
			if (this.#reconciling === reconciling) this.#reconciling = null;
		}
	}

	async #upgradeSearchDatabase(): Promise<void> {
		if (!this.#db || !this.#db_name) return;
		const scope = this.#scope;
		const index_paths = this.#allIndexPaths();
		let wanted = 1;
		for (const state of Object.values(this.#entities)) wanted += state.config_version;

		if (wanted > this.#db.version || this.#indexesDiffer(this.#db, index_paths)) {
			const version = Math.max(wanted, this.#db.version + 1);
			// Dropped along with the connection: a read that starts while the
			// upgrade runs must wait or go to the server, never meet a closed one.
			this.#db.close();
			this.#db = null;
			this.#store = null;
			this.#engine = null;
			let upgraded: IDBDatabase;
			try {
				upgraded = await openSearchDatabase({
					name: this.#db_name,
					version,
					index_paths,
					extra_stores: WORKER_STORES,
					delete_stores: [LEGACY_SEARCH_INDEX_STORE],
					factory: this.#idb_factory,
				});
			} catch (error) {
				// The upgrade could not run (another connection blocking past the
				// timeout, storage revoked mid-session). Fall back to server-only
				// mode rather than killing init — a later use retries the reopen.
				console.error(
					'[database] failed to upgrade the search database — continuing in server-only mode',
					error,
				);
				return;
			}
			// Signed out or switched to another database while it opened.
			if (scope !== this.#scope) {
				upgraded.close();
				return;
			}
			this.#db = upgraded;
			this.#attachVersionChange(upgraded);
		}

		this.#store = new IdbSearchStore(this.#db, { index_paths });
		for (const state of Object.values(this.#entities)) {
			this.#store.register(state.client_type);
		}
		this.#engine = new IdbSearchEngine(this.#store);
	}

	/** Every declared `docs` index across every entity type, de-duplicated. */
	#allIndexPaths(): DocIndexPath[] {
		const paths = new Map<string, DocIndexPath>();
		for (const state of Object.values(this.#entities)) {
			for (const declaration of state.index_paths) {
				const existing = paths.get(declaration.path);
				// Two types declaring the same path with different arity is a schema
				// conflict IDB cannot express (one index, one keyPath). `multiEntry`
				// wins: it indexes scalars too, so the range scan stays a superset.
				if (!existing || (declaration.multi_entry && !existing.multi_entry)) {
					paths.set(declaration.path, declaration);
				}
			}
		}
		return [...paths.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
	}

	/**
	 * Whether the live `docs` indexes are not exactly the declared ones —
	 * by name AND by physical shape. A path whose declared arity flips
	 * (`'string'` → `'string[]'`, or the "multiEntry wins" merge changing its
	 * pick) keeps its index name but needs a different keyPath/multiEntry
	 * shape; a stale index of the wrong shape returns zero rows from every
	 * probe, silently excluding documents. Shape drift therefore forces the
	 * same version bump a name change does.
	 */
	#indexesDiffer(db: IDBDatabase, index_paths: readonly DocIndexPath[]): boolean {
		for (const name of SEARCH_STORE_NAMES) {
			if (!db.objectStoreNames.contains(name)) return true;
		}
		for (const store of WORKER_STORES) {
			if (!db.objectStoreNames.contains(store.name)) return true;
		}
		if (db.objectStoreNames.contains(LEGACY_SEARCH_INDEX_STORE)) return true;
		const txn = db.transaction(DOCS_STORE, 'readonly');
		try {
			const docs = txn.objectStore(DOCS_STORE);
			const live = new Set(Array.from(docs.indexNames));
			if (live.size !== index_paths.length) return true;
			for (const declaration of index_paths) {
				const name = docIndexName(declaration.path);
				if (!live.has(name)) return true;
				if (!docIndexShapeMatches(docs.index(name), declaration)) return true;
			}
			return false;
		} finally {
			txn.abort();
		}
	}

	/**
	 * Release the connection when another tab needs to upgrade.
	 *
	 * Production is a SharedWorker (one connection), but the per-tab `Worker`
	 * fallback gives every tab its own connection to one database — without this,
	 * the tab that upgrades gets `onblocked` (a 503) forever.
	 */
	#attachVersionChange(db: IDBDatabase): void {
		db.onversionchange = () => {
			db.close();
			if (this.#db === db) {
				this.#db = null;
				this.#store = null;
				this.#engine = null;
			}
		};
	}

	/**
	 * Lazily reopen the database after `versionchange` released it (item: a
	 * closed connection must degrade one call, not the whole session). Single-
	 * flighted, and failure is throttled so a broken environment does not retry
	 * on every call. No-op when the store is live or IDB was never available.
	 */
	async #ensureStore(): Promise<void> {
		if (this.#reconciling) await this.#reconciling;
		if (this.#wiped || this.#engine || !this.#db_name || this.#idb_unavailable) return;
		if (Date.now() - this.#reopen_failed_at < 5_000) return;
		this.#reopen_promise ??= (async () => {
			const db = await openSearchDatabase({
				name: this.#db_name as string,
				extra_stores: WORKER_STORES,
				factory: this.#idb_factory,
			});
			this.#db = db;
			this.#attachVersionChange(db);
			await this.#reconcileSearchDatabase();
		})();
		try {
			await this.#reopen_promise;
			this.#reopen_failed_at = 0;
		} catch (error) {
			this.#reopen_failed_at = Date.now();
			this.#db = null;
			this.#store = null;
			this.#engine = null;
			console.error('[database] failed to reopen the search database', error);
		} finally {
			this.#reopen_promise = null;
		}
	}

	// -----------------------------------------------------------------------
	// Cross-worker invalidation (dedicated-Worker fallback)
	// -----------------------------------------------------------------------

	/**
	 * Under the per-tab `Worker` fallback (no SharedWorker — Chrome Android),
	 * every tab runs its own worker over ONE shared IndexedDB. Without a
	 * channel, tab B's in-memory dictionary cache never learns tab A's tokens,
	 * its subscriptions never re-run for A's writes, and both tabs run sync
	 * loops. A `BroadcastChannel` named after the database carries commit
	 * invalidations; harmless under a SharedWorker (one instance, no peers).
	 */
	#openChannel(db_name: string): void {
		if (typeof BroadcastChannel === 'undefined') return;
		this.#channel?.close();
		const channel = new BroadcastChannel(databaseChannelName(db_name));
		// Node exposes `unref` — never keep a process alive for this channel.
		(channel as unknown as { unref?: () => void }).unref?.();
		channel.onmessage = (event: MessageEvent) => {
			const data = event.data as {
				type?: string;
				source?: string;
				entity_types?: string[];
			} | null;
			if (!data || data.source === this.#instance_id) return;
			// A peer wiped the database (sign-out). Drop everything silently —
			// this tab is signing out too, so its subscribers must NOT be
			// notified (no UI flash between the wipe and the app's navigation).
			if (data.type === 'wiped') {
				this.#applyRemoteWipe();
				return;
			}
			if (data.type !== 'invalidate') return;
			void this.#applyRemoteInvalidation(data.entity_types ?? []).catch(() => {});
		};
		this.#channel = channel;
	}

	/** Tell peer workers over the same database that these types changed. */
	#broadcastInvalidation(entity_types: readonly string[]): void {
		if (this.#wiped || !this.#channel || entity_types.length === 0) return;
		try {
			this.#channel.postMessage({
				type: 'invalidate',
				source: this.#instance_id,
				entity_types: [...entity_types],
			});
		} catch {
			// A closed channel (tear-down race) — nothing to invalidate anymore.
		}
	}

	/** A peer worker committed writes: refresh caches and re-run subscribers. */
	async #applyRemoteInvalidation(entity_types: string[]): Promise<void> {
		const known = entity_types.filter((entity_type) => this.#entities[entity_type]);
		if (known.length === 0) return;
		const scope = this.#scope;
		// Cheap full drop: the peer's writes may have added/removed dictionary
		// tokens this instance cached in memory. The next query reloads from IDB.
		this.#store?.clearDictionaryCache();
		// Adopt the peer's persisted sync window when it is newer than ours, so
		// routing (start_updated_at === 0) reflects the sync the peer ran.
		if (this.#db) {
			for (const entity_type of known) {
				const meta = await idbGet<SyncMeta>(this.#db, 'sync_meta', entity_type).catch(
					() => undefined,
				);
				if (scope !== this.#scope || !this.#db) return;
				const state = this.#entities[entity_type];
				if (!meta || !state || meta.last_synced_at <= state.last_synced_at) continue;
				state.start_updated_at = meta.start_updated_at;
				state.end_updated_at = meta.end_updated_at;
				state.last_synced_at = meta.last_synced_at;
			}
		}
		this.#notifySubscribers(known);
	}

	/**
	 * Sign-out data wipe: silence first, then delete everything persisted.
	 *
	 * Order matters for the no-flash guarantee:
	 * 1. Clear `#search_subscribers` and set `#wiped` synchronously — from this
	 *    line on, no subscriber notification can fire (`#notifySubscribers` is a
	 *    no-op) and no new sync can start.
	 * 2. Wait for an in-flight sync to observe the flag and stop — its loop
	 *    bails at the next await boundary instead of writing into (or notifying
	 *    about) a database that is about to disappear.
	 * 3. Close this worker's IDB connection, tell peer workers (dedicated-Worker
	 *    fallback) to silently drop theirs, then `deleteDatabase`. Peers that
	 *    have not processed the broadcast yet are released by the
	 *    `versionchange` event the deletion fires (their `#attachVersionChange`
	 *    handler closes on it), so the deletion cannot block forever.
	 *
	 * The worker stays alive but inert; the next `init()` (fresh sign-in)
	 * clears the wiped flag and rebuilds from scratch. Under a SharedWorker
	 * this wipes for every tab of the origin by design — sign-out is
	 * account-level.
	 */
	async wipe(): Promise<void> {
		// 1. Silence — synchronously, before any await.
		this.#wiped = true;
		// In-flight CRUD and queries of the wiped session must not write into
		// the database a later sign-in creates under the same name.
		this.#scope++;
		this.#entity_listeners = [];
		this.#tombstones.clear();
		// The queue's database is about to be deleted; a drain mid-wipe would
		// resurrect rows into a store that no longer exists.
		this.#outbox?.stop();
		this.#outbox = null;
		this.#search_subscribers = [];
		this.#stopLivenessSweep();
		this.#pending_notify.clear();
		this.#pending_refreshes.clear();
		this.#server_search_cache.clear();
		this.#server_search_generation.clear();

		// 2. Let an in-flight sync run into the wiped flag and stop. This also
		//    honors the single-flight lock: no sync loop survives this await.
		if (this.#sync_in_flight) await this.#sync_in_flight.catch(() => {});

		// 3. Tell peers to silently drop, close our connection, delete the db.
		if (this.#channel) {
			try {
				this.#channel.postMessage({ type: 'wiped', source: this.#instance_id });
			} catch {
				// A closed channel (tear-down race) — no peers to tell.
			}
		}
		if (this.#db) {
			this.#db.close();
			this.#db = null;
		}
		this.#store = null;
		this.#engine = null;
		this.#entities = {};
		this.#reopen_promise = null;
		this.#reopen_failed_at = 0;

		// Bounded like the sibling deletes: a peer connection that never
		// releases (a tab that is not listening for `versionchange`) must not
		// hang sign-out. The delete request stays queued and completes once
		// that connection closes.
		if (this.#db_name && !this.#idb_unavailable) {
			await deleteDatabase(this.#db_name, this.#idb_factory, SIBLING_DELETE_TIMEOUT_MS);
		}
	}

	/**
	 * A peer worker wiped the shared database (sign-out in another tab). Drop
	 * every in-memory trace WITHOUT notifying subscribers — this tab is signing
	 * out too, and its displayed UI must stay frozen until the app navigates.
	 */
	#applyRemoteWipe(): void {
		this.#wiped = true;
		this.#scope++;
		this.#entity_listeners = [];
		this.#tombstones.clear();
		this.#outbox?.stop();
		this.#outbox = null;
		this.#search_subscribers = [];
		this.#stopLivenessSweep();
		this.#pending_notify.clear();
		this.#pending_refreshes.clear();
		this.#server_search_cache.clear();
		this.#server_search_generation.clear();
		if (this.#db) {
			this.#db.close();
			this.#db = null;
		}
		this.#store = null;
		this.#engine = null;
		this.#entities = {};
		this.#reopen_promise = null;
		this.#reopen_failed_at = 0;
	}

	async destroy(): Promise<void> {
		this.#scope++;
		this.#outbox?.stop();
		this.#outbox = null;
		this.#outbox_listeners = [];
		this.#entity_listeners = [];
		this.#tombstones.clear();
		this.#search_subscribers = [];
		this.#stopLivenessSweep();
		this.#store = null;
		this.#engine = null;
		if (this.#db) {
			this.#db.close();
			this.#db = null;
		}
		this.#channel?.close();
		this.#channel = null;
		this.#db_name = undefined;
		this.#entities = {};
		this.#pending_refreshes.clear();
	}

	// -----------------------------------------------------------------------
	// Sync
	// -----------------------------------------------------------------------

	/**
	 * Pull every change since the stored cursors. `caught_up` is true only
	 * when every client-mode entity finished its sync this run; a run that
	 * failed (a non-OK response, the network, a page that did not apply),
	 * stopped at the page cap, was abandoned, or was skipped because another
	 * tab holds the sync, answers false. A call made while a run is in flight
	 * shares that run when it covers every type asked for, and otherwise
	 * starts its own once that run ends, so its answer is about its own types.
	 */
	async sync(entity_types?: string[]): Promise<SyncResult> {
		if (this.#wiped) return { caught_up: false };
		// Single-flight: concurrent sync calls (e.g. several tabs sharing this
		// worker) would interleave cursor updates and corrupt pagination state.
		// A sync of a previous scope does not count — it bails at its next
		// checkpoint, and the new scope's first sync must not wait it out.
		if (this.#sync_in_flight && this.#sync_scope === this.#scope) {
			if (this.#inFlightSyncCovers(entity_types)) return this.#sync_in_flight;
			// A narrower run is in flight (one type's recovery, say): its answer
			// says nothing about the rest. Run what was asked for after it.
			return this.#sync_in_flight.then(
				() => this.sync(entity_types),
				() => this.sync(entity_types),
			);
		}
		this.#sync_scope = this.#scope;
		this.#sync_types = entity_types;
		const run: Promise<SyncResult> = this.#syncSingleFlight(entity_types).finally(() => {
			if (this.#sync_in_flight === run) this.#sync_in_flight = null;
		});
		this.#sync_in_flight = run;
		return run;
	}

	/** Whether the in-flight sync runs every type `entity_types` asks for. */
	#inFlightSyncCovers(entity_types: string[] | undefined): boolean {
		const running = this.#sync_types;
		if (running === undefined) return true;
		return (entity_types ?? Object.keys(this.#entities)).every((type) =>
			running.includes(type),
		);
	}

	/**
	 * Cross-TAB single flight, on top of the in-instance one above: under the
	 * dedicated-Worker fallback every tab has its own worker over one shared
	 * database, and two concurrent sync loops would interleave cursor writes.
	 * Web Locks arbitrates; when another tab already holds the lock this run is
	 * skipped — that tab's commit broadcast invalidates us when it lands.
	 * Harmless under a SharedWorker (one instance, the lock is always free).
	 */
	async #syncSingleFlight(entity_types?: string[]): Promise<SyncResult> {
		const locks =
			typeof navigator !== 'undefined'
				? (navigator as { locks?: LockManager }).locks
				: undefined;
		if (!locks || !this.#db_name) return { caught_up: await this.#runSync(entity_types) };
		let caught_up = false;
		await locks.request(
			`delight-db-sync-${this.#db_name}`,
			{ ifAvailable: true },
			async (lock) => {
				if (!lock) return;
				caught_up = await this.#runSync(entity_types);
			},
		);
		return { caught_up };
	}

	/**
	 * Pages through the server's sync endpoint until every entity is caught up.
	 *
	 * Each entity tracks a synced window [start_updated_at, end_updated_at]:
	 * - `start_updated_at === undefined` — never synced. Request with no range:
	 *   the server returns the NEWEST page first (descending).
	 * - `start_updated_at > 0` — backfill in progress. Request the page of
	 *   history older than our window (`end_updated_at: state.start_updated_at`,
	 *   descending) until we reach the server's first_updated_at.
	 * - `start_updated_at === 0` — backfill complete. Request changes newer than
	 *   our window (`start_updated_at: state.end_updated_at`, ascending).
	 *
	 * The range for each entity is sent in the per-entity body fields (which the
	 * server treats as authoritative range overrides) — never in both the body
	 * and URL params, which previously made the cursor echo back as a range and
	 * re-fetched the same page forever.
	 *
	 * Resolves whether every client-mode entity finished (see {@link sync}).
	 */
	async #runSync(entity_types?: string[]): Promise<boolean> {
		const scope = this.#scope;
		/** Whether this run must stop: a wipe, or a switch to another scope. */
		const abandoned = () => this.#wiped || scope !== this.#scope;
		// A `versionchange` may have released the connection — try to reopen
		// before giving up on the run.
		await this.#ensureStore();
		if (abandoned() || !this.#db) return false;

		const types = entity_types ?? Object.keys(this.#entities);
		if (types.length === 0) return true;

		/** Entities that need no further pages this run */
		const done = new Set<string>();
		/** Entities that are confirmed fully caught up with the server */
		const caught_up = new Set<string>();
		/** Entities whose local index this run changed — broadcast to peers. */
		const changed = new Set<string>();
		/**
		 * Entities whose routing decision flipped THIS run: the backfill hit the
		 * `start_updated_at === 0` sentinel, so subscriptions that were answering
		 * from the server may now route client-side. They need a re-run even when
		 * no document changed.
		 */
		const routing_flipped = new Set<string>();

		let num_requests = 0;
		let pages_without_changes = 0;
		while (num_requests++ < 50) {
			// A denied type is dropped from the request entirely — asking again
			// only earns the same refusal, and an empty per-entity result would
			// otherwise read as "the server doesn't know this type".
			const client_types = types.filter(
				(t) =>
					this.#entities[t]?.search_mode === 'client' &&
					!this.#entities[t]?.denied &&
					!done.has(t),
			);
			if (client_types.length === 0) break;

			// Build the per-entity sync ranges for this page
			const entity_request: Record<string, unknown> = {};
			const descending_request = new Set<string>();
			for (const entity_type of client_types) {
				const state = this.#entities[entity_type];
				// The backfill ceiling rides only on backfill-phase (descending)
				// requests: a table the client already fully mirrors keeps syncing
				// incrementally however large it grows — the download was already
				// paid for, and ascending pages are cheap. The ceiling exists to
				// prevent the big download, not to evict a finished index.
				const defer_over =
					state.max_synced_docs !== undefined
						? { defer_over: state.max_synced_docs }
						: undefined;
				if (state.start_updated_at === undefined) {
					// Never synced — newest page first
					entity_request[entity_type] = {
						config_version: state.config_version,
						...defer_over,
					};
					descending_request.add(entity_type);
				} else if (state.start_updated_at > 0) {
					// Backfilling — the page of history just older than our window
					entity_request[entity_type] = {
						config_version: state.config_version,
						end_updated_at: state.start_updated_at,
						...defer_over,
					};
					descending_request.add(entity_type);
				} else {
					// Backfill complete — changes newer than our window
					entity_request[entity_type] = {
						config_version: state.config_version,
						start_updated_at: state.end_updated_at ?? 0,
					};
				}
			}

			let body: SyncResponse | undefined;
			try {
				const response = await this.#request(`/api/sync`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ entity: entity_request }),
				});
				if (!response.ok) return false; // leave state resumable; do NOT mark synced
				body = (await response.json().catch(() => undefined)) as SyncResponse | undefined;
			} catch {
				return false; // network error — leave state resumable; do NOT mark synced
			}
			if (!body) return false;
			// A wipe or a scope switch landed while the request was in flight —
			// nothing this page carries may be written or notified about: the
			// stores and entity states now belong to another database.
			if (abandoned()) return false;

			let any_changes = false;

			for (const entity_type of client_types) {
				const state = this.#entities[entity_type];
				const entity_result = body.entity[entity_type];
				if (!entity_result) {
					// The server doesn't know this entity type — nothing more to do,
					// but don't mark it as successfully synced either
					done.add(entity_type);
					continue;
				}

				// Handle schema changes — wipe the local index and restart this
				// entity's sync from scratch (the old window refers to documents
				// shaped by the old schema), and drop the cached entities
				if (
					entity_result.config &&
					entity_result.config_version !== state.config_version
				) {
					await this.#applyConfigBump(
						entity_type,
						entity_result.config,
						entity_result.config_version,
					);
					if (abandoned()) return false;
					descending_request.add(entity_type);
					changed.add(entity_type);
				}

				if (entity_result.total_count !== undefined) {
					state.server_total = entity_result.total_count;
				}
				if (entity_result.denied) {
					// A permission refusal, not a size one: no re-probe, ever. The
					// type leaves the sync request for good (the flag is persisted,
					// so a reload doesn't re-attempt the backfill either) and its
					// queries route to the server — which may still answer them,
					// under its own per-request rules.
					const newly_denied = !state.denied;
					state.denied = true;
					done.add(entity_type);
					// The routing decision changed for a type that may have been
					// answering locally a moment ago.
					routing_flipped.add(entity_type);
					// Only the TRANSITION purges: a denied type is dropped from
					// every later request, and a reload restores the flag before
					// the first one, so this runs at most once per revocation.
					if (newly_denied) {
						await this.#purgeDeniedEntity(entity_type);
						if (abandoned()) return false;
						changed.add(entity_type);
					}
					continue;
				}

				if (entity_result.deferred) {
					// The table exceeds this entity's `max_synced_docs` — the server
					// withheld the page. No cursor moved; queries keep routing to the
					// server (the window stays incomplete). The next sync run re-probes
					// (count-only), so shrinking below the ceiling resumes the
					// backfill by itself.
					state.deferred = true;
					done.add(entity_type);
					continue;
				}
				state.deferred = false;

				const store = this.#store;
				if (!store) {
					done.add(entity_type);
					continue;
				}

				// Created and updated are the same operation for the index. The wire's
				// document is indexed VERBATIM (§7.0) — no client-side re-projection,
				// no type guarding, nothing that can throw and drop a page's tail.
				const descending = descending_request.has(entity_type);
				const { docs: inserts, ordered } = inTimelineOrder(
					[...(entity_result.created ?? []), ...(entity_result.updated ?? [])] as Record<
						string,
						unknown
					>[],
					descending,
				);
				const deleted = entity_result.deleted ?? [];
				const had_changes = inserts.length > 0 || deleted.length > 0;
				if (had_changes) {
					any_changes = true;
					changed.add(entity_type);
				}

				// The window this whole page grows to — computed, not yet adopted. It
				// is only true once the last of its rows has committed.
				const next_start = entity_result.start_updated_at
					? Math.min(entity_result.start_updated_at, state.start_updated_at ?? Infinity)
					: state.start_updated_at;
				const next_end = entity_result.end_updated_at
					? Math.max(entity_result.end_updated_at, state.end_updated_at ?? 0)
					: state.end_updated_at;

				// A page can hold thousands of documents, and each one is dozens of
				// index rows. Written in one transaction, that is seconds in which
				// every read of the database waits, and a tab closed in the middle
				// leaves the browser undoing all of it before the next open answers.
				// So the page goes in short steps. Each is one transaction: its
				// documents, the entity-cache rows they invalidate, and a cursor that
				// covers exactly what has been written so far commit or abort
				// together. That is the §7.6 invariant — the synced window can never
				// outrun the persisted index — and it means an interrupted page
				// resumes after its last step instead of starting over.
				let written = 0;
				do {
					const step_size = state.sync_step ?? SYNC_STEP_START;
					const step = inserts.slice(written, written + step_size);
					const first_step = written === 0;
					const last_step = written + step.length >= inserts.length;

					// What is indexed right now for this step's rows: a websocket push
					// may already have delivered a newer version than this page carries,
					// and the page must not roll it back.
					const step_ids = step
						.map((doc) => doc[state.primary_key])
						.filter((id) => id !== undefined && id !== null)
						.map(String);
					let current = new Map<string, { sparse_doc: Record<string, unknown> }>();
					if (step_ids.length > 0) {
						try {
							current = await store.getDocs(entity_type, step_ids);
						} catch {
							// Unreadable means "nothing to compare against" — the page wins.
						}
						if (abandoned()) return false;
					}
					// Rows with mutations still in the outbox: the page predates them.
					// Their cached entity (which carries the local edit) stays and no
					// reader is told to refetch; `#reapplyPending` below restores the
					// edit in the index.
					const queued = new Set<string>();
					if (this.#outbox && step.length > 0) {
						for (const row of await this.#outbox.pending([entity_type])) {
							queued.add(String(row.id));
						}
						if (abandoned()) return false;
					}

					const writes: DocWrite[] = [];
					const extra_ops: ExtraStoreOp[] = [];
					/** Rows whose cached entity this step drops — `db.get` readers refetch. */
					const touched: (string | number)[] = [];
					// The page's deletes carry no time of their own, so all of them go
					// with the first step: removing a row that is gone is never early.
					for (const id of first_step ? deleted : []) {
						writes.push({ entity_type, doc_id: String(id), sparse_doc: null });
						touched.push(id);
						// A row deleted on another device must not keep being served by get()
						if (state.cache_enabled) {
							extra_ops.push({
								store: 'entities',
								action: 'delete',
								key: `${entity_type}/${id}`,
							});
						}
					}
					for (const doc of step) {
						const doc_id = doc[state.primary_key];
						if (doc_id === undefined || doc_id === null) {
							console.error(
								`[database] sync page for ${entity_type} contained a document with no ${state.primary_key} — skipped`,
							);
							continue;
						}
						if (
							this.#isStaleWrite(entity_type, doc_id as string | number, doc, current)
						) {
							continue;
						}
						writes.push({ entity_type, doc_id: String(doc_id), sparse_doc: doc });
						if (queued.has(String(doc_id))) continue;
						touched.push(doc_id as string | number);
						// The cached full row predates this change. Dropping it in the same
						// transaction means `get()` can never serve the old row once the
						// index (and every list) shows the new one.
						if (state.cache_enabled) {
							extra_ops.push({
								store: 'entities',
								action: 'delete',
								key: `${entity_type}/${doc_id}`,
							});
						}
					}

					/** The window once this step has committed. */
					let step_start = next_start;
					let step_end = next_end;
					if (!last_step) {
						// Up to the last timestamp that is completely in. Rows that share
						// one can fall on both sides of a step, and the next request
						// starts strictly past the cursor.
						const reached = ordered
							? lastWholeTimestamp(inserts, written + step.length)
							: undefined;
						step_start =
							descending && reached !== undefined ? reached : state.start_updated_at;
						step_end = descending
							? reached !== undefined
								? next_end
								: state.end_updated_at
							: (reached ?? state.end_updated_at);
					}
					const next_synced_at = Date.now();
					extra_ops.push({
						store: 'sync_meta',
						action: 'put',
						key: entity_type,
						value: this.#syncMetaFor(entity_type, state, {
							last_synced_at: next_synced_at,
							start_updated_at: step_start,
							end_updated_at: step_end,
						}),
					});

					// Re-check at every await boundary: a wipe or scope switch mid-page
					// must stop the loop before the next write or notification.
					if (abandoned()) return false;
					const began_at = performance.now();
					try {
						await store.applyWrites(writes, { extra_ops });
					} catch (error) {
						// The step did not land. The in-memory window is still the
						// persisted one, so the next run re-requests from exactly here.
						console.error(
							`[database] failed to apply a sync page for ${entity_type}`,
							error,
						);
						return false;
					}
					if (abandoned()) return false;
					if (step.length === step_size) {
						state.sync_step = nextSyncStep(step_size, performance.now() - began_at);
					}
					// The page's upper bound is on the server's clock and no earlier than
					// any delete it carries, so it orders against later pushes exactly.
					for (const id of first_step ? deleted : []) {
						this.#rememberDelete(
							entity_type,
							id,
							entity_result.end_updated_at || undefined,
						);
					}
					this.#publishEntityChanges([{ entity_type, ids: touched }]);

					state.start_updated_at = step_start;
					state.end_updated_at = step_end;
					state.last_synced_at = next_synced_at;
					written += step.length;
				} while (written < inserts.length);

				if (descending_request.has(entity_type)) {
					// Backfill page: done when we've reached the oldest change the
					// server knows about (or there was nothing left to return)
					const reached_oldest =
						!entity_result.first_updated_at ||
						!had_changes ||
						(state.start_updated_at !== undefined &&
							state.start_updated_at <= entity_result.first_updated_at);
					if (reached_oldest) {
						state.start_updated_at = 0; // sentinel: full history synced
						routing_flipped.add(entity_type);
						// Changes may have landed while we were backfilling — only fully
						// caught up if the server's newest change is inside our window
						if ((entity_result.last_updated_at || 0) <= (state.end_updated_at ?? 0)) {
							done.add(entity_type);
							caught_up.add(entity_type);
						}
					}
				} else {
					// Ascending page: done when the server has nothing newer
					if ((entity_result.last_updated_at || 0) <= (state.end_updated_at ?? 0)) {
						done.add(entity_type);
						caught_up.add(entity_type);
					}
				}
			}

			// (No index snapshot to persist here any more: each step above already
			// committed its documents and its cursor in one transaction.)

			// Safety valve: two consecutive pages with no changes at all means the
			// server isn't giving us anything new — stop rather than spin. (One
			// empty page is normal when transitioning from backfill to ascending.)
			pages_without_changes = any_changes ? 0 : pages_without_changes + 1;
			if (pages_without_changes >= 2) break;
		}

		if (abandoned()) return false;

		// Every client-mode entity needs no further pages (caught up, deferred,
		// or unknown to the server) — not cut off by the page cap or the
		// no-progress valve.
		const finished = types.every((t) => {
			const state = this.#entities[t];
			return !state || state.search_mode !== 'client' || state.denied || done.has(t);
		});

		// Only entities that are confirmed caught up are marked as synced
		for (const t of caught_up) {
			this.#entities[t].synced = true;
		}

		// Final cursor persist: the in-memory window can be one step ahead of the
		// last committed page (the backfill-complete sentinel above), never behind.
		const persist_types = types.filter((t) => this.#entities[t]);
		await this.#persistSyncState(persist_types);
		if (abandoned()) return false;

		// The server's answer predates everything still in the outbox, so a
		// synced page would otherwise erase local edits until the queue drains.
		// Layered back on BEFORE the notifications, so subscribers never observe
		// the intermediate state.
		if (changed.size > 0) await this.#reapplyPending([...changed], scope);
		if (abandoned()) return false;

		// Peer workers over the same database (dedicated-Worker fallback) must
		// drop their dictionary caches and re-run their subscribers too.
		this.#broadcastInvalidation([...changed]);

		// Notify active search subscribers — only for entities whose data changed
		// or whose routing just flipped. Notifying every requested type would bump
		// `#server_search_generation` on a quiet poll and force server-routed
		// subscriptions to refetch over the network for nothing.
		const notify_types = [...new Set([...changed, ...routing_flipped])];
		if (notify_types.length > 0) this.#notifySubscribers(notify_types);
		return finished;
	}

	// -----------------------------------------------------------------------
	// CRUD
	// -----------------------------------------------------------------------

	/** Create — no optimistic insert, POST to server first */
	async create(
		entity_type: string,
		data: Record<string, unknown>,
	): Promise<Record<string, unknown>> {
		const state = this.#entities[entity_type];
		if (!state) throw unknownEntityType(entity_type);
		if (this.#outbox) return this.#createQueued(entity_type, data, state);
		const scope = this.#scope;

		const response = await this.#request(`/api/${entity_type}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(data),
		});
		if (!response.ok) {
			throw await transferableFromResponse(response, `Create ${entity_type} failed`);
		}
		this.#authenticated();
		const server_entity = (await response.json()) as Record<string, unknown>;
		// The row exists on the server regardless; only the local mirror of a
		// scope this worker has since left must stay untouched.
		if (scope !== this.#scope) return server_entity;

		// Index the new row optimistically (the sync echo replaces this document
		// with the server's own sparse projection). The server has already
		// confirmed the row, so a failed local write must trigger the same
		// window-rollback + resync recovery an external change uses — otherwise
		// the row is invisible to local search until the next app-driven sync.
		if (this.#acceptsLocalWrites(entity_type)) {
			const applied = await this.#indexEntity(entity_type, server_entity, true);
			if (scope !== this.#scope) return server_entity;
			if (!applied) this.#recoverDroppedIndexWrite(entity_type, server_entity);
			this.#notifySubscribers([entity_type]);
		}

		// Cache in IDB
		if (this.#cachesEntities(entity_type) && this.#db) {
			const id = server_entity[state.primary_key] as string | number;
			await idbPut(this.#db, 'entities', `${entity_type}/${id}`, {
				entity_type,
				id,
				data: server_entity,
				updated_at: Date.now(),
			} satisfies CachedEntity);
		}

		return server_entity;
	}

	/**
	 * Get — returns IDB cache with background refresh.
	 *
	 * Resolves `undefined` when the server answers 404 (the row does not
	 * exist). Any other failed response rejects with a transferable
	 * `DelightError` carrying its status.
	 *
	 * Pass `skip_background_refresh: true` when the caller trusts that its
	 * IDB is being kept current through another channel (e.g. a live
	 * websocket). In that mode we still return the cached row immediately
	 * but don't spawn the safety-net refetch for stale entries. Defaults
	 * to `false` so callers without a push channel keep the refresh-if-
	 * stale behavior.
	 */
	async get(
		entity_type: string,
		id: string | number,
		force_refresh?: boolean,
		on_refresh?: (data: Record<string, unknown>) => void,
		skip_background_refresh?: boolean,
	): Promise<Record<string, unknown> | undefined> {
		const state = this.#entities[entity_type];
		if (!state) throw unknownEntityType(entity_type);
		const scope = this.#scope;

		// Try IDB cache first (unless force_refresh)
		if (!force_refresh && state.cache_enabled && this.#db) {
			const cached = await idbGet<CachedEntity>(
				this.#db,
				'entities',
				`${entity_type}/${id}`,
			);
			if (cached?.data) {
				// Read from the database the call started in; returned as is,
				// but a scope that has since moved on starts no refresh into it.
				if (scope !== this.#scope) return cached.data;
				// Only background refresh if stale and not already in-flight,
				// and only when the caller hasn't opted out.
				if (!skip_background_refresh) {
					const key = `${entity_type}/${id}`;
					const stale = Date.now() - (cached.updated_at ?? 0) > REFRESH_STALE_MS;
					if (stale && !this.#pending_refreshes.has(key)) {
						this.#pending_refreshes.add(key);
						this.#backgroundRefresh(entity_type, id, on_refresh)
							.catch(() => {})
							.finally(() => this.#pending_refreshes.delete(key));
					}
				}
				return cached.data;
			}
		}

		return this.#fetchAndCache(entity_type, id);
	}

	async update(
		entity_type: string,
		id: string | number,
		data: Record<string, unknown>,
	): Promise<Record<string, unknown>> {
		const state = this.#entities[entity_type];
		if (!state) throw unknownEntityType(entity_type);
		if (this.#outbox) {
			return this.#whileApplying(
				{ entity_type, operation: 'update', id, patch: data },
				(op_id) => this.#updateQueued(entity_type, id, data, state, op_id),
			);
		}
		const scope = this.#scope;

		// Store the pre-update document for rollback — the indexed sparse doc,
		// read straight out of the `docs` store by primary key.
		let prev_doc: Record<string, unknown> | undefined;
		if (this.#acceptsLocalWrites(entity_type)) {
			prev_doc = await this.#indexedDocument(entity_type, id);
			if (scope !== this.#scope) throw scopeChanged();

			// Optimistic update
			if (prev_doc) {
				const optimistic = { ...mergeRow(prev_doc, data), updated_at: Date.now() };
				await this.#indexEntity(entity_type, optimistic);
				if (scope !== this.#scope) throw scopeChanged();
				this.#notifySubscribers([entity_type]);
			}
		}

		// PATCH to server
		let server_entity: Record<string, unknown>;
		try {
			const response = await this.#request(`/api/${entity_type}/${id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(data),
			});
			if (!response.ok) {
				await this.#rollbackIndex(entity_type, id, prev_doc, scope);
				throw await transferableFromResponse(
					response,
					`Update ${entity_type}/${id} failed`,
				);
			}
			this.#authenticated();
			server_entity = (await response.json()) as Record<string, unknown>;
		} catch (error) {
			if (DelightError.is(error)) throw error;
			await this.#rollbackIndex(entity_type, id, prev_doc, scope);
			throw error;
		}
		if (scope !== this.#scope) return server_entity;

		// Replace the optimistic overlay with the server's own data. A failed
		// local write here leaves the STALE optimistic document in local search —
		// recover the same way applyExternalChange does.
		if (this.#acceptsLocalWrites(entity_type)) {
			const applied = await this.#indexEntity(entity_type, server_entity, true);
			if (scope !== this.#scope) return server_entity;
			if (!applied) this.#recoverDroppedIndexWrite(entity_type, server_entity);
			this.#notifySubscribers([entity_type]);
		}

		// Update IDB cache
		if (this.#cachesEntities(entity_type) && this.#db) {
			await idbPut(this.#db, 'entities', `${entity_type}/${id}`, {
				entity_type,
				id,
				data: server_entity,
				updated_at: Date.now(),
			} satisfies CachedEntity);
		}

		return server_entity;
	}

	async delete(entity_type: string, id: string | number): Promise<void> {
		const state = this.#entities[entity_type];
		if (!state) throw unknownEntityType(entity_type);
		if (this.#outbox) {
			return this.#whileApplying(
				{ entity_type, operation: 'delete', id, patch: undefined },
				(op_id) => this.#deleteQueued(entity_type, id, state, op_id),
			);
		}
		const scope = this.#scope;

		// Store for rollback, then remove optimistically
		let prev_doc: Record<string, unknown> | undefined;
		if (state.search_mode === 'client') {
			prev_doc = await this.#indexedDocument(entity_type, id);
			if (scope !== this.#scope) throw scopeChanged();
			await this.#removeFromIndex(entity_type, id);
			if (scope !== this.#scope) throw scopeChanged();
			this.#notifySubscribers([entity_type]);
		}

		// DELETE on server
		try {
			const response = await this.#request(`/api/${entity_type}/${id}`, {
				method: 'DELETE',
			});
			if (!response.ok) {
				await this.#rollbackIndex(entity_type, id, prev_doc, scope);
				throw await transferableFromResponse(
					response,
					`Delete ${entity_type}/${id} failed`,
				);
			}
			this.#authenticated();
		} catch (error) {
			if (DelightError.is(error)) throw error;
			await this.#rollbackIndex(entity_type, id, prev_doc, scope);
			throw error;
		}
		if (scope !== this.#scope) return;
		this.#rememberDelete(entity_type, id, updatedAtOf(prev_doc));

		// Remove from IDB cache
		if (state.cache_enabled && this.#db) {
			await idbDelete(this.#db, 'entities', `${entity_type}/${id}`);
		}
	}

	/* ---------------------------------------------------------------------- */
	/* Queued CRUD — the `offline: true` path                                 */
	/* ---------------------------------------------------------------------- */

	/**
	 * Create through the outbox.
	 *
	 * The primary key is minted **here**, before anything is queued, because
	 * every mutation queued behind this one already names the row. That is only
	 * possible for a string key — a numeric one belongs to the database — so an
	 * offline create against a `primary_key_type: 'number'` table is a loud
	 * refusal rather than a row that changes identity on landing.
	 *
	 * The returned entity is the local projection, not the server's row: server
	 * defaults, derived fields and the authoritative `created_at` arrive with
	 * the echo when the queue drains.
	 */
	async #createQueued(
		entity_type: string,
		data: Record<string, unknown>,
		state: EntitySyncState,
	): Promise<Record<string, unknown>> {
		const scope = this.#scope;
		const primary_key = state.primary_key;
		const supplied = data[primary_key];
		if (
			supplied === undefined &&
			this.#tables[entity_type]?.primary_key_type === 'number'
		) {
			throw DelightError.transferable({
				message: `Cannot create a ${entity_type} offline: the table has a numeric primary key, which only the server can assign. Give the table a string primary key, or supply the id yourself.`,
				status: 400,
				code: 'offline_create_unsupported',
			});
		}
		const id = (supplied as string | number | undefined) ?? generateTimestampID();
		// The client clock, used for display and for the local projection only —
		// the server's `updated_at` is what any ordering decision reads.
		const now = Date.now();
		const body = { ...data, [primary_key]: id };
		const optimistic = { ...body, created_at: now, updated_at: now };

		if (this.#acceptsLocalWrites(entity_type)) {
			await this.#indexEntity(entity_type, optimistic);
			if (scope !== this.#scope) throw scopeChanged();
			this.#notifySubscribers([entity_type]);
		}
		if (this.#cachesEntities(entity_type) && this.#db) {
			await idbPut(this.#db, 'entities', `${entity_type}/${id}`, {
				entity_type,
				id,
				data: optimistic,
				updated_at: now,
			} satisfies CachedEntity);
			if (scope !== this.#scope) throw scopeChanged();
		}

		await this.#queue(entity_type, 'create', id, body, now);
		return optimistic;
	}

	/**
	 * Update through the outbox — optimistic overlay first, queue second.
	 *
	 * Returns the cached row with the patch merged in. With no cached row it is
	 * only the indexed projection plus the patch (or just the patch, for a table
	 * the index does not hold): fields outside both are absent, not cleared.
	 */
	async #updateQueued(
		entity_type: string,
		id: string | number,
		data: Record<string, unknown>,
		state: EntitySyncState,
		op_id: string,
	): Promise<Record<string, unknown>> {
		const scope = this.#scope;
		const now = Date.now();
		let optimistic: Record<string, unknown> = {
			...data,
			[state.primary_key]: id,
			updated_at: now,
		};
		if (this.#acceptsLocalWrites(entity_type)) {
			const previous = await this.#indexedDocument(entity_type, id);
			if (scope !== this.#scope) throw scopeChanged();
			if (previous) optimistic = { ...mergeRow(previous, data), updated_at: now };
			await this.#indexEntity(entity_type, optimistic);
			if (scope !== this.#scope) throw scopeChanged();
			this.#notifySubscribers([entity_type]);
		}
		if (this.#cachesEntities(entity_type) && this.#db) {
			const cached = await idbGet<CachedEntity>(
				this.#db,
				'entities',
				`${entity_type}/${id}`,
			).catch(() => undefined);
			if (scope !== this.#scope || !this.#db) throw scopeChanged();
			// The cached row is the whole entity, so the patch merges into it
			// directly; the index document is only the searchable projection.
			// Without one, the projection plus the patch is missing every field
			// the index does not hold: cached, `get()` would serve it as the
			// whole entity. Left uncached, the next read fetches the server's row
			// and applies the queued patch on top.
			if (cached) {
				const merged = {
					...mergeRow(cached.data, data),
					[state.primary_key]: id,
					updated_at: now,
				};
				await idbPut(this.#db, 'entities', `${entity_type}/${id}`, {
					entity_type,
					id,
					data: merged,
					updated_at: now,
				} satisfies CachedEntity);
				if (scope !== this.#scope) throw scopeChanged();
				optimistic = merged;
			}
		}

		await this.#queue(entity_type, 'update', id, data, now, op_id);
		return optimistic;
	}

	/** Delete through the outbox. */
	async #deleteQueued(
		entity_type: string,
		id: string | number,
		state: EntitySyncState,
		op_id: string,
	): Promise<void> {
		const scope = this.#scope;
		if (this.#acceptsLocalWrites(entity_type)) {
			const previous = await this.#indexedDocument(entity_type, id);
			if (scope !== this.#scope) throw scopeChanged();
			this.#rememberDelete(entity_type, id, updatedAtOf(previous));
			await this.#removeFromIndex(entity_type, id);
			if (scope !== this.#scope) throw scopeChanged();
			this.#notifySubscribers([entity_type]);
		}
		if (state.cache_enabled && this.#db) {
			await idbDelete(this.#db, 'entities', `${entity_type}/${id}`);
			if (scope !== this.#scope) throw scopeChanged();
		}
		await this.#queue(entity_type, 'delete', id, undefined, Date.now(), op_id);
	}

	/**
	 * Append one mutation and kick the drain.
	 *
	 * The append happens after the optimistic apply and before any network
	 * attempt, which is the whole point: a tab killed between the two still
	 * reloads into a state where the edit is both visible and queued.
	 */
	async #queue(
		entity_type: string,
		operation: 'create' | 'update' | 'delete',
		id: string | number,
		patch: Record<string, unknown> | undefined,
		created_at: number,
		op_id = generateTimestampID(),
	): Promise<void> {
		await this.#ensureStore();
		await this.#outbox!.enqueue({
			op_id,
			entity_type,
			operation,
			id,
			patch,
			created_at,
			attempts: 0,
			next_attempt_at: 0,
		});
		void this.#outbox!.drain();
	}

	/** Run `apply` with its mutation in {@link #applying} until it is queued. */
	async #whileApplying<T>(
		mutation: Pick<OutboxRow, 'entity_type' | 'operation' | 'id' | 'patch'>,
		apply: (op_id: string) => Promise<T>,
	): Promise<T> {
		const row: OutboxRow = {
			...mutation,
			op_id: generateTimestampID(),
			created_at: Date.now(),
			attempts: 0,
			next_attempt_at: 0,
		};
		this.#applying.add(row);
		try {
			return await apply(row.op_id);
		} finally {
			this.#applying.delete(row);
		}
	}

	/**
	 * Apply a change that originated outside this tab (e.g. a websocket
	 * event). Upserts/removes the single entity in the index + IDB and notifies
	 * search subscribers — much cheaper than a full `sync([entity_type])`.
	 *
	 * - With `sparse`, that document is indexed verbatim; with only `data`, the
	 *   full entity is reshaped like `toSparse`.
	 * - `data` refreshes the entity cache only for a row that is already
	 *   cached — rows this client never read are not persisted — unless
	 *   `read_by_caller` says the caller fetched the row itself. Without
	 *   `data`, the cached row is dropped so the next read refetches it.
	 * - With neither, just that entity is fetched from the server.
	 * - A change older than what is already indexed (or than a recent delete)
	 *   is ignored.
	 *
	 * Returns the applied entity, or `undefined` for deletes, events without
	 * `data`, ignored stale events, and failed fetches.
	 */
	async applyExternalChange(
		entity_type: string,
		event_type: 'create' | 'update' | 'delete',
		id: string | number,
		data?: Record<string, unknown>,
		sparse?: Record<string, unknown>,
		read_by_caller = false,
	): Promise<Record<string, unknown> | undefined> {
		const state = this.#entities[entity_type];
		if (!state) return undefined;
		const scope = this.#scope;
		// The cached row must be refreshed or dropped, so wait out an upgrade
		// rather than skip it for want of a connection.
		await this.#ensureStore();
		if (scope !== this.#scope) return undefined;

		// A row this device has queued changes for is one the server has not
		// finished hearing about. Its broadcast is therefore stale by
		// construction, and applying it would flicker the optimistic state away
		// and back. The drain's own echo is what settles the row.
		if (this.#outbox && (await this.#hasQueuedMutation(entity_type, id))) {
			return undefined;
		}
		if (scope !== this.#scope) return undefined;

		if (event_type === 'delete') {
			if (state.search_mode === 'client') {
				const previous = await this.#indexedDocument(entity_type, id);
				if (scope !== this.#scope) return undefined;
				this.#rememberDelete(entity_type, id, updatedAtOf(previous));
				await this.#removeFromIndex(entity_type, id);
				if (scope !== this.#scope) return undefined;
			} else {
				this.#rememberDelete(entity_type, id, undefined);
			}
			if (state.cache_enabled && this.#db) {
				await idbDelete(this.#db, 'entities', `${entity_type}/${id}`);
				if (scope !== this.#scope) return undefined;
			}
			this.#notifySubscribers([entity_type]);
			return undefined;
		}

		// create / update — need the entity data
		const entity = data;
		if (!entity && !sparse) {
			// Fall back to a single-entity fetch rather than a full-type sync.
			// #fetchAndCache already updates the index + IDB + notifies.
			return this.#fetchAndCache(entity_type, id).catch(() => undefined);
		}

		const index_doc = sparse ?? entity!;
		const current = this.#store
			? await this.#store.getDocs(entity_type, [String(id)]).catch(() => new Map())
			: new Map();
		if (scope !== this.#scope) return undefined;
		if (this.#isStaleWrite(entity_type, id, index_doc, current)) return undefined;

		if (state.cache_enabled && this.#db) {
			if (entity && this.#cachesEntities(entity_type)) {
				const row = {
					entity_type,
					id,
					data: entity,
					updated_at: Date.now(),
				} satisfies CachedEntity;
				if (read_by_caller)
					await idbPut(this.#db, 'entities', `${entity_type}/${id}`, row);
				else await idbPutIfPresent(this.#db, 'entities', `${entity_type}/${id}`, row);
			} else {
				// A change announced without its row: whatever is cached is now
				// out of date, and the next read must go to the server for it.
				await idbDelete(this.#db, 'entities', `${entity_type}/${id}`);
			}
			if (scope !== this.#scope) return undefined;
		}

		if (this.#acceptsLocalWrites(entity_type)) {
			// Index the server's sparse projection when the event carries it —
			// that is exactly the document a sync page would deliver, so it is
			// indexed verbatim. The full entity is the fallback for servers that
			// don't send `sparse` yet, and is reshaped like `toSparse` would.
			const applied = sparse
				? await this.#indexDocuments(entity_type, [
						{ entity_type, doc_id: String(id), sparse_doc: sparse },
					])
				: await this.#indexEntity(entity_type, index_doc);
			if (scope !== this.#scope) return undefined;
			if (!applied) this.#recoverDroppedIndexWrite(entity_type, index_doc);
		}

		this.#notifySubscribers([entity_type]);
		return entity;
	}

	/**
	 * Optimistically patch a document in the LOCAL index only — no server
	 * write, no IDB entity-cache change. Live search subscribers re-run
	 * immediately, so the UI reflects the change within a frame. The caller
	 * owns making the authoritative server write through some other channel
	 * (whose websocket echo/sync then replaces this overlay with real data).
	 * Returns false when the entity isn't in a patchable client index.
	 */
	async applyLocalPatch(
		entity_type: string,
		id: string | number,
		patch: Record<string, unknown>,
	): Promise<boolean> {
		if (!this.#acceptsLocalWrites(entity_type)) return false;
		const scope = this.#scope;
		const current = await this.#indexedDocument(entity_type, id);
		if (!current || scope !== this.#scope) return false;
		const applied = await this.#indexEntity(entity_type, { ...current, ...patch });
		if (scope !== this.#scope) return false;
		this.#notifySubscribers([entity_type]);
		return applied;
	}

	// -----------------------------------------------------------------------
	// List
	// -----------------------------------------------------------------------

	/**
	 * List/search one entity type, locally or on the server (§7.6 routing
	 * policy).
	 *
	 * The client answer and the server answer are identical **only when the
	 * corpora match**. A partial window is a different corpus — different
	 * membership, different global BM25 statistics — so a query is only answered
	 * locally when the local index is known to hold the whole table.
	 * `query.source` forces the decision per query.
	 *
	 * `allow_cached` is internal, passed only by the subscription paths: a
	 * server-routed result may then answer from the short-TTL cache. One-shot
	 * calls and manual refreshes never set it — "refresh" must mean the
	 * network.
	 */
	async list(
		entity_type: string,
		query: SearchQueryInput,
		allow_cached = false,
	): Promise<WorkerSearchResult> {
		const state = this.#entities[entity_type];
		if (!state) throw unknownEntityType(entity_type);
		const scope = this.#scope;

		// A `versionchange` may have released the database — reopen before
		// routing so one upgrade in another tab degrades one call at most.
		await this.#ensureStore();
		// The store reopened under another scope's database: this query's
		// entity state no longer describes it.
		if (scope !== this.#scope) throw scopeChanged();
		if (!this.#routesToClient(state, query)) {
			return this.#serverSearch(entity_type, query, allow_cached);
		}
		// Capture ONCE: `#engine` can be nulled by a `versionchange` between the
		// routing check and the call (the TOCTOU `this.#engine!` used to hide).
		const engine = this.#engine;
		if (!engine) return this.#serverSearch(entity_type, query, allow_cached);

		let results: SearchQueryResults<Record<string, unknown>>;
		try {
			results = await engine.list(entity_type, query as SearchQuery);
		} catch (error) {
			// A malformed query fails the same way on both drivers (`core/*` throws
			// the same `DelightError`); make it survive the worker boundary rather
			// than arriving as a bare `Error` with no status.
			if (DelightError.is(error)) {
				throw DelightError.transferable({
					message: error.message,
					status: error.status,
					code: error.code,
					detail: error.detail,
				});
			}
			// The connection closed under a running query (an upgrade here or in
			// another tab): ask again over whatever replaced it.
			if (engine !== this.#engine) return this.list(entity_type, query, allow_cached);
			throw error;
		}
		return {
			hits: results.hits.map((hit) => ({
				id: String(hit.id),
				document: hit.document,
				score: hit.score,
				...(hit.highlights ? { highlights: hit.highlights } : {}),
			})),
			count: results.count,
			mode: 'client',
		};
	}

	/**
	 * The first field named by this query that is indexed only on the server,
	 * or `undefined`.
	 *
	 * Every place a query can name a property is checked — `where`, `order`,
	 * `facets`, `boost`, `fields`, `distinct_on` — because naming one of these
	 * fields means the local index provably cannot answer: the value was never
	 * synced, so the field is not in the client's schema and every document
	 * would look like it is missing one.
	 *
	 * A bare `term` search is deliberately **not** caught. Its default
	 * `fields: '*'` means "everything indexed here", which on the client is
	 * legitimately a subset — that is coverage-based routing doing its job, not
	 * a query that cannot be answered.
	 */
	#serverOnlyFieldIn(entity_type: string, query: SearchQuery): string | undefined {
		const server_only = this.#tables[entity_type]?.server_indexed_fields;
		if (!server_only?.length) return undefined;
		const named = new Set<string>();
		const add = (value: unknown): void => {
			if (typeof value === 'string') named.add(value);
		};
		for (const field of Object.keys(query.where ?? {})) add(field);
		for (const entry of query.order ?? []) {
			if (typeof entry === 'string') add(entry);
			else if (entry && typeof entry === 'object')
				add((entry as { field?: unknown }).field);
		}
		for (const field of Object.keys(query.facets ?? {})) add(field);
		for (const field of Object.keys(query.boost ?? {})) add(field);
		if (Array.isArray(query.fields))
			for (const field of query.fields as string[]) add(field);
		add(query.distinct_on);
		return server_only.find((field) => named.has(field));
	}

	/**
	 * The routing decision, in the plan's order.
	 *
	 * 1. **Vector (and hybrid) queries always go to the server.** No embeddings
	 *    exist on the client at all (§4.9, and the §7.0 sync strip). Forcing
	 *    `source: 'client'` on one is a caller error (also a type error at the
	 *    public API), not a silent server fallback.
	 * 2. **`query.source`** overrides everything else per query. `'client'` on
	 *    a `search_mode: 'server'` entity is a caller error — that type never
	 *    syncs, so no local index exists to answer from.
	 * 3. **Coverage.** The local index is authoritative only when the synced
	 *    window covers the whole table: `start_updated_at === 0` is the
	 *    backfill-complete sentinel. `search_mode: 'server'` opts a type out
	 *    entirely; `search_mode: 'client'` opts it in regardless of coverage
	 *    (the app is asserting local-first semantics — as does a per-query
	 *    `source: 'client'`).
	 *
	 * An unavailable engine (IDB blocked, `versionchange` in flight) always
	 * answers `false` — even under `source: 'client'`, the server is the only
	 * degraded-mode fallback that can answer at all.
	 */
	#routesToClient(state: EntitySyncState, query: SearchQueryInput): boolean {
		const source = query.source;
		const server_only = this.#serverOnlyFieldIn(
			state.client_type.entity_type,
			query as SearchQuery,
		);
		if (server_only) {
			if (source === 'client') {
				throw DelightError.transferable({
					message:
						`source: 'client' cannot be combined with '${server_only}' — the field is ` +
						'declared serverOnly() and never reaches the client index',
					status: 400,
					code: 'invalid_search_source',
				});
			}
			return false;
		}
		if (requiresServer(query as SearchQuery)) {
			if (source === 'client') {
				throw DelightError.transferable({
					message:
						"source: 'client' cannot be combined with `vector` — vector search is server-only",
					status: 400,
					code: 'invalid_search_source',
				});
			}
			return false;
		}
		if (source === 'client' && state.search_mode === 'server') {
			throw DelightError.transferable({
				message:
					`source: 'client' is not available for '${state.client_type.entity_type}' — ` +
					"the entity is configured search_mode: 'server' and has no local index",
				status: 400,
				code: 'invalid_search_source',
			});
		}
		// `sparse: false` asks for FULL entities, which only the server has —
		// the local index stores sparse documents. Combining it with an explicit
		// `source: 'client'` is a caller error (also a type error at the public
		// API via `ValidSearchQuery`), same treatment as `vector`.
		if ((query as { sparse?: boolean }).sparse === false) {
			if (source === 'client') {
				throw DelightError.transferable({
					message:
						"source: 'client' cannot be combined with `sparse: false` — full entities only exist on the server",
					status: 400,
					code: 'invalid_search_source',
				});
			}
			return false;
		}
		if (!this.#engine || !this.#store) return false;
		// A denied type has no trustworthy local corpus and never will — it
		// routes to the server exactly like `search_mode: 'server'`, overriding
		// a forced-client config and a per-query `source: 'client'` alike.
		// Unlike the configured case this is NOT a caller error: the refusal
		// arrives at runtime, long after the query was written.
		if (state.denied) return false;
		if (source === 'server') return false;
		if (source === 'client') return true;
		if (state.search_mode === 'server') return false;
		const forced_client = this.#forced_client.has(state.client_type.entity_type);
		return forced_client || state.start_updated_at === 0;
	}

	/**
	 * Subscribe to search results that auto-update when the index changes.
	 *
	 * `token` is the client's query sequence number; every result delivered to
	 * `callback` echoes the token of the query it answered, so the client can
	 * discard a slow result that a newer push has already overtaken. A failed
	 * search is delivered as `{ error }` rather than silently as empty results.
	 *
	 * `client_id` names the Web Lock the client holds for its lifetime: the
	 * dead-tab sweep drops the subscription once that lock is gone. Without
	 * one, the sweep calls `ping` and drops the subscription when the ping
	 * rejects or has gone unanswered for five sweeps in a row.
	 */
	async subscribe(
		entity_type: string,
		query: SearchQueryInput,
		callback: (result: WorkerSearchResult) => void,
		token = 0,
		ping?: () => unknown,
		client_id?: string,
	): Promise<string> {
		const id = `sub_${++this.#subscriber_counter}`;
		// A subscribe that lands after a sign-out wipe (an in-flight message)
		// must neither register nor call back — the tab is signing out.
		if (this.#wiped) return id;
		this.#search_subscribers.push({
			id,
			entity_type,
			query,
			query_token: token,
			callback,
			ping,
			client_id,
		});
		this.#startLivenessSweep();

		let result: WorkerSearchResult;
		try {
			result = { ...(await this.list(entity_type, query, true)), token };
		} catch (error) {
			result = {
				hits: [],
				count: 0,
				mode: 'server',
				token,
				error: searchErrorPayload(error),
			};
		}
		// Dropped meanwhile (unsubscribed, a scope switch, a wipe): the result
		// belongs to nobody.
		if (!this.#search_subscribers.some((sub) => sub.id === id)) return id;
		try {
			callback(result);
		} catch {
			// ignore callback errors
		}

		return id;
	}

	/**
	 * Update the query for an existing subscription. Resolves `false` when the
	 * id is unknown (the dead-tab sweep dropped it, or a scope switch did): the
	 * client then subscribes again.
	 */
	async updateSubscription(
		subscriber_id: string,
		query: SearchQueryInput,
		token?: number,
	): Promise<boolean> {
		const sub = this.#search_subscribers.find((s) => s.id === subscriber_id);
		if (!sub) return false;
		sub.query = query;
		if (token !== undefined) sub.query_token = token;
		const echo = sub.query_token;

		let result: WorkerSearchResult;
		try {
			result = { ...(await this.list(sub.entity_type, query, true)), token: echo };
		} catch (error) {
			result = {
				hits: [],
				count: 0,
				mode: 'server',
				token: echo,
				error: searchErrorPayload(error),
			};
		}
		if (!this.#search_subscribers.includes(sub)) return true;
		try {
			sub.callback(result);
		} catch {
			// ignore
		}
		return true;
	}

	/** Unsubscribe from search updates. */
	async unsubscribe(subscriber_id: string): Promise<void> {
		this.#search_subscribers = this.#search_subscribers.filter(
			(s) => s.id !== subscriber_id,
		);
		if (!this.#hasPortListeners()) this.#stopLivenessSweep();
	}

	/** Whether anything registered over a port is left for the sweep to check. */
	#hasPortListeners(): boolean {
		return (
			this.#search_subscribers.length > 0 ||
			this.#outbox_listeners.length > 0 ||
			this.#entity_listeners.length > 0
		);
	}

	/**
	 * Start the dead-tab sweep. A tab that crashes or navigates without
	 * `unsubscribe()` leaves listeners whose callbacks post into a closed port
	 * forever — a subscriber's query keeps executing on every notification and
	 * the entry never goes away (SharedWorker ports have no close event).
	 */
	#startLivenessSweep(): void {
		if (this.#liveness_timer !== null || !this.#hasPortListeners()) return;
		const timer = setInterval(() => {
			void this.#sweepDeadSubscribers();
		}, SUBSCRIBER_SWEEP_MS);
		// Node exposes `unref` — never keep a process alive for the sweep.
		(timer as unknown as { unref?: () => void }).unref?.();
		this.#liveness_timer = timer;
	}

	#stopLivenessSweep(): void {
		if (this.#liveness_timer === null) return;
		clearInterval(this.#liveness_timer);
		this.#liveness_timer = null;
	}

	/**
	 * Drop the listeners of tabs that are gone. A client holds a Web Lock
	 * named `client_id` for its lifetime, and the lock goes away with the tab
	 * (closed, crashed, navigated away), so a listener whose lock is neither
	 * held nor pending belongs to nobody. Timing cannot tell that apart from a
	 * tab whose main thread is paused (an open `confirm()`, a debugger, a
	 * frozen background tab), which would never be told and never resubscribe.
	 *
	 * Without a lock to check, the listener's `ping` is called. One that
	 * rejects drops it. One that never answers may be a paused tab, or a
	 * closed one whose port will never answer: it is dropped only after
	 * {@link SUBSCRIBER_MISSED_PINGS_MAX} sweeps in a row without an answer.
	 */
	async #sweepDeadSubscribers(): Promise<void> {
		if (this.#wiped || !this.#hasPortListeners()) {
			this.#stopLivenessSweep();
			return;
		}
		const listeners: {
			id: string;
			client_id?: string;
			ping?: () => unknown;
			missed_pings?: number;
		}[] = [
			...this.#search_subscribers,
			...this.#outbox_listeners,
			...this.#entity_listeners,
		];
		const held = await heldLockNames();
		const dead = new Set<string>();
		await Promise.all(
			listeners.map(async (listener) => {
				if (held && listener.client_id !== undefined) {
					if (!held.has(listener.client_id)) dead.add(listener.id);
					return;
				}
				if (!listener.ping) return;
				const outcome = await Promise.race([
					Promise.resolve()
						.then(() => listener.ping!())
						.then(
							() => 'answered' as const,
							() => 'rejected' as const,
						),
					new Promise<'unanswered'>((resolve) => {
						setTimeout(() => resolve('unanswered'), SUBSCRIBER_PING_TIMEOUT_MS);
					}),
				]);
				if (outcome === 'answered') {
					listener.missed_pings = 0;
				} else if (outcome === 'rejected') {
					dead.add(listener.id);
				} else {
					listener.missed_pings = (listener.missed_pings ?? 0) + 1;
					if (listener.missed_pings >= SUBSCRIBER_MISSED_PINGS_MAX) dead.add(listener.id);
				}
			}),
		);
		if (dead.size > 0) {
			this.#search_subscribers = this.#search_subscribers.filter(
				(sub) => !dead.has(sub.id),
			);
			this.#outbox_listeners = this.#outbox_listeners.filter((l) => !dead.has(l.id));
			this.#entity_listeners = this.#entity_listeners.filter((l) => !dead.has(l.id));
		}
		if (!this.#hasPortListeners()) this.#stopLivenessSweep();
	}

	// -----------------------------------------------------------------------
	// Private helpers
	// -----------------------------------------------------------------------

	/**
	 * Whether an incoming server version of a row is older than what this
	 * worker already holds for it — so writing it would roll the row back.
	 *
	 * Sync pages and websocket pushes travel separately and land in any order.
	 * Two checks: against the indexed document's `updated_at` (`current` is a
	 * prefetched lookup when the caller has one), and against a recent delete,
	 * which a page fetched before the delete would otherwise resurrect. A
	 * write without an `updated_at` cannot be ordered and is let through.
	 */
	#isStaleWrite(
		entity_type: string,
		id: string | number,
		incoming: Record<string, unknown>,
		current: Map<string, { sparse_doc: Record<string, unknown> }>,
	): boolean {
		const incoming_at = updatedAtOf(incoming);
		if (incoming_at === undefined) return false;
		const indexed_at = updatedAtOf(current.get(String(id))?.sparse_doc);
		if (indexed_at !== undefined && incoming_at < indexed_at) return true;
		const key = `${entity_type}/${id}`;
		const tombstone = this.#tombstones.get(key);
		if (!tombstone) return false;
		if (Date.now() - tombstone.at > TOMBSTONE_TTL_MS) {
			this.#tombstones.delete(key);
			return false;
		}
		return incoming_at <= tombstone.updated_at;
	}

	/**
	 * Remember a delete for {@link TOMBSTONE_TTL_MS}. `updated_at` is a time on
	 * the server's clock no earlier than the delete: the deleted row's indexed
	 * `updated_at`, or a sync page's window end. Without one nothing is
	 * recorded. The client's own clock cannot stand in: it is compared against
	 * server `updated_at` values, and a client clock running ahead would drop a
	 * legitimate re-create.
	 */
	#rememberDelete(
		entity_type: string,
		id: string | number,
		updated_at: number | undefined,
	): void {
		if (updated_at === undefined) return;
		const now = Date.now();
		const key = `${entity_type}/${id}`;
		this.#tombstones.delete(key);
		this.#tombstones.set(key, { updated_at, at: now });
		// Insertion order is age order: trim expired entries from the front, and
		// the oldest live ones past the size cap.
		for (const [old_key, tombstone] of this.#tombstones) {
			if (
				now - tombstone.at <= TOMBSTONE_TTL_MS &&
				this.#tombstones.size <= TOMBSTONE_MAX
			) {
				break;
			}
			this.#tombstones.delete(old_key);
		}
	}

	/**
	 * `row` with this row's queued mutations applied in order, the way
	 * {@link #reapplyPending} applies them to the index. `row` is `undefined`
	 * when the result is "no such row" (a queued delete, or nothing to start
	 * from and nothing queued). `except` leaves one operation out: the one whose
	 * answer `row` is.
	 */
	async #withPending(
		entity_type: string,
		id: string | number,
		row: Record<string, unknown> | undefined,
		except?: string,
	): Promise<Record<string, unknown> | undefined> {
		const state = this.#entities[entity_type];
		if (!this.#outbox || !state) return row;
		const pending = (await this.#unsent(entity_type, id)).filter(
			(mutation) => mutation.op_id !== except,
		);
		let current = row;
		for (const mutation of pending) {
			if (mutation.operation === 'delete') current = undefined;
			else if (mutation.operation === 'create') {
				current = {
					...mergeRow(current, mutation.patch ?? {}),
					[state.primary_key]: mutation.id,
					created_at: mutation.created_at,
					updated_at: mutation.created_at,
				};
			} else {
				current = mergeRow(
					{ [state.primary_key]: mutation.id, ...current },
					mutation.patch ?? {},
				);
			}
		}
		return current;
	}

	/** Whether the outbox still holds an unsent mutation for this exact row. */
	async #hasQueuedMutation(entity_type: string, id: string | number): Promise<boolean> {
		return (await this.#unsent(entity_type, id)).length > 0;
	}

	/** This row's unsent mutations, oldest first, the ones not queued yet included. */
	async #unsent(entity_type: string, id: string | number): Promise<OutboxRow[]> {
		if (!this.#outbox) return [];
		// Read before the queue is: one that is queued meanwhile is then in both
		// rather than in neither.
		const applying = [...this.#applying];
		const queued = await this.#outbox.pending([entity_type]);
		const queued_ids = new Set(queued.map((row) => row.op_id));
		return [...queued, ...applying.filter((row) => !queued_ids.has(row.op_id))].filter(
			(row) => row.entity_type === entity_type && String(row.id) === String(id),
		);
	}

	/** Undo an optimistic index change by rewriting the previous document. */
	async #rollbackIndex(
		entity_type: string,
		id: string | number,
		prev_doc: Record<string, unknown> | undefined,
		scope: number,
	): Promise<void> {
		if (scope !== this.#scope) return;
		if (!prev_doc || !this.#acceptsLocalWrites(entity_type)) return;
		await this.#indexDocuments(entity_type, [
			{ entity_type, doc_id: String(id), sparse_doc: prev_doc },
		]);
		if (scope !== this.#scope) return;
		this.#notifySubscribers([entity_type]);
	}

	/**
	 * Server-side search. Always throws on an error response — masking one as
	 * `{ hits: [], count: 0 }` used to blank live result lists silently. The
	 * subscription paths catch and deliver the error to their callback; one-shot
	 * callers let it cross the worker boundary with its status intact.
	 */
	async #serverSearch(
		entity_type: string,
		query: SearchQueryInput,
		allow_cached = false,
	): Promise<WorkerSearchResult> {
		const params = encodeSearchQuery({ sparse: true, ...query });
		const qs = params.toString();
		const cache_key = `${entity_type}?${qs}`;
		const generation = this.#server_search_generation.get(entity_type) ?? 0;
		if (allow_cached) {
			const cached = this.#server_search_cache.get(cache_key);
			if (
				cached &&
				cached.generation === generation &&
				Date.now() - cached.at < SERVER_SEARCH_CACHE_TTL_MS
			) {
				// Re-insert to mark as recently used (Map preserves insertion order).
				this.#server_search_cache.delete(cache_key);
				this.#server_search_cache.set(cache_key, cached);
				return cached.result;
			}
		}
		const scope = this.#scope;
		const response = await this.#request(`/api/${entity_type}${qs ? '?' : ''}${qs}`);
		if (!response.ok) {
			throw await transferableFromResponse(response, `List ${entity_type} failed`);
		}

		const body = (await response.json()) as {
			hits?: { id: string; document: Record<string, unknown>; score: number }[];
			count?: number;
		};
		const result: WorkerSearchResult = {
			hits: body.hits ?? [],
			count: body.count ?? 0,
			mode: 'server',
		};
		// Answered after a scope switch: the caller gets it, the new scope's
		// cache does not.
		if (scope !== this.#scope) return result;
		// Store under the generation read BEFORE the fetch: if a change landed
		// while the request was in flight, the bumped generation makes this
		// entry unservable rather than a stale hit.
		this.#server_search_cache.set(cache_key, {
			result,
			at: Date.now(),
			generation,
		});
		if (this.#server_search_cache.size > SERVER_SEARCH_CACHE_MAX) {
			const oldest = this.#server_search_cache.keys().next().value;
			if (oldest !== undefined) this.#server_search_cache.delete(oldest);
		}
		return result;
	}

	/**
	 * Fetch from server and cache in IDB.
	 *
	 * A 404 resolves `undefined` — the row does not exist, a real answer. Any
	 * other failure rejects with a transferable `DelightError` carrying the
	 * response's status, so a reader can tell "missing" from "could not load".
	 *
	 * If the scope changes (or a wipe lands) while the request is in flight,
	 * the answer is still returned to the caller, but nothing is written or
	 * notified: the stores now belong to another database.
	 */
	async #fetchAndCache(
		entity_type: string,
		id: string | number,
	): Promise<Record<string, unknown> | undefined> {
		const state = this.#entities[entity_type];
		if (!state) return undefined;
		const scope = this.#scope;

		const response = await this.#request(`/api/${entity_type}/${id}`);
		const abandoned = () => scope !== this.#scope;
		if (response.status !== 404 && !response.ok) {
			throw await transferableFromResponse(response, `Get ${entity_type}/${id} failed`);
		}
		let server_row: Record<string, unknown> | undefined;
		if (response.ok) {
			server_row = (await response.json()) as Record<string, unknown>;
		}
		if (abandoned()) return server_row;
		// The server has not heard about mutations still in the outbox: the row
		// this device shows (and the one cached and returned) is the server's
		// with them applied on top.
		const data = await this.#withPending(entity_type, id, server_row);
		if (abandoned()) return server_row;
		if (!data) {
			// The entity no longer exists (on the server, or locally once its
			// queued delete is applied) — purge the stale cache entry so get()
			// stops resurrecting it
			if (state.cache_enabled && this.#db) {
				await idbDelete(this.#db, 'entities', `${entity_type}/${id}`);
			}
			if (!abandoned() && state.search_mode === 'client') {
				await this.#removeFromIndex(entity_type, id);
				if (!abandoned()) this.#notifySubscribers([entity_type]);
			}
			return undefined;
		}

		if (this.#cachesEntities(entity_type) && this.#db) {
			await idbPut(this.#db, 'entities', `${entity_type}/${id}`, {
				entity_type,
				id,
				data,
				updated_at: Date.now(),
			} satisfies CachedEntity);
			if (abandoned()) return data;
		}

		// Refresh the local index too (reshaped like `toSparse` — a full entity
		// carries fields the index has no business tokenizing)
		if (this.#acceptsLocalWrites(entity_type)) {
			await this.#indexEntity(entity_type, data);
			if (abandoned()) return data;
			this.#notifySubscribers([entity_type]);
		}

		return data;
	}

	/** Background refresh: fetches fresh data from server, updates IDB, notifies caller */
	async #backgroundRefresh(
		entity_type: string,
		id: string | number,
		on_refresh?: (data: Record<string, unknown>) => void,
	): Promise<void> {
		const scope = this.#scope;
		const fresh = await this.#fetchAndCache(entity_type, id);
		// A refresh that resolves after a sign-out wipe must not reach the
		// client — its handles are frozen and nothing may repaint. One that
		// resolves after a scope switch carries the old scope's row, and the
		// handle waiting for it (it survives `setScope`) now shows the new one.
		if (fresh && on_refresh && !this.#wiped && scope === this.#scope) {
			try {
				on_refresh(fresh);
			} catch {
				// ignore
			}
		}
	}

	/**
	 * Write one document into the index, reshaped like `toSparse` would.
	 *
	 * For documents that came off the wire use {@link #indexDocuments} instead —
	 * those are already the server's projection and are indexed verbatim (§7.0).
	 *
	 * A full entity never carries derived fields (only the server's sparse
	 * projection does), so the ones it lacks keep their indexed values: the
	 * document replaces the stored one whole. For a read that is the right
	 * value, since the row did not change and sync never resends it.
	 *
	 * After a write the carried values may be stale (their source fields just
	 * changed), so pass `resync_derived` for a server's write response: when
	 * any value was carried, a sync of the type follows, and its page brings
	 * the server's fresh sparse document.
	 */
	async #indexEntity(
		entity_type: string,
		entity: Record<string, unknown>,
		resync_derived = false,
	): Promise<boolean> {
		const state = this.#entities[entity_type];
		if (!state) return false;
		const id = entity[state.primary_key];
		if (id === undefined || id === null || id === '') return false;
		const scope = this.#scope;
		const sparse_doc = toSparseLike(state.schema, entity, state.carried_fields);
		const missing = state.derived_fields.filter(
			(path) => readPath(entity, path) === undefined,
		);
		let carried = false;
		if (missing.length > 0) {
			const current = await this.#indexedDocument(
				entity_type,
				id as string | number,
			).catch(() => undefined);
			// The read straddled a scope switch: this row belongs to the old one.
			if (scope !== this.#scope) return false;
			if (current) {
				for (const path of missing) {
					const value = readPath(current, path);
					if (value === undefined || value === null) continue;
					writePath(sparse_doc, path, value);
					carried = true;
				}
			}
		}
		const applied = await this.#indexDocuments(entity_type, [
			{ entity_type, doc_id: String(id), sparse_doc },
		]);
		if (applied && carried && resync_derived && scope === this.#scope) {
			void this.sync([entity_type]).catch(() => {});
		}
		return applied;
	}

	/** Remove one document from the index. */
	async #removeFromIndex(entity_type: string, id: string | number): Promise<boolean> {
		return this.#indexDocuments(entity_type, [
			{ entity_type, doc_id: String(id), sparse_doc: null },
		]);
	}

	/**
	 * Apply document writes in one transaction. Never throws; returns false when
	 * the batch could not be written, which the caller turns into a resync (an
	 * external change) or a logged loss (a local optimistic write).
	 */
	async #indexDocuments(entity_type: string, writes: DocWrite[]): Promise<boolean> {
		const scope = this.#scope;
		await this.#ensureStore();
		const store = this.#store;
		if (!store) return false;
		try {
			await store.applyWrites(writes);
			this.#broadcastInvalidation([entity_type]);
			return true;
		} catch (error) {
			// The connection closed under the write (an upgrade here or in another
			// tab), and the transaction with it: write to whatever replaced it.
			if (store !== this.#store && scope === this.#scope) {
				return this.#indexDocuments(entity_type, writes);
			}
			console.error(
				`[database] failed to index ${writes.length} ${entity_type} document(s)`,
				error,
			);
			return false;
		}
	}

	/**
	 * A server-confirmed change could not be written to the local index. Roll
	 * the synced window back to just before the change and resync, otherwise
	 * the row stays stale/absent in local search until a full rebuild — the
	 * same recovery {@link applyExternalChange} has always used. Skipped in
	 * server-only mode (no store means no local index to be stale).
	 */
	#recoverDroppedIndexWrite(entity_type: string, doc: Record<string, unknown>): void {
		const state = this.#entities[entity_type];
		if (!state || !this.#store) return;
		const changed_at = typeof doc.updated_at === 'number' ? doc.updated_at : undefined;
		if (changed_at && state.end_updated_at && state.end_updated_at >= changed_at) {
			state.end_updated_at = changed_at - 1;
		}
		state.synced = false;
		this.sync([entity_type]).catch(() => {});
	}

	/** The indexed sparse document for one primary key, if it is indexed. */
	async #indexedDocument(
		entity_type: string,
		id: string | number,
	): Promise<Record<string, unknown> | undefined> {
		if (!this.#store) return undefined;
		const rows = await this.#store.getDocs(entity_type, [String(id)]);
		return rows.get(String(id))?.sparse_doc;
	}

	/**
	 * A server-side schema change: drop everything local for the type and resync.
	 *
	 * The persisted window described documents shaped by the old schema, so it is
	 * reset to "never synced" and the backfill starts over. The `docs` indexes are
	 * re-derived too, which is a *database* change — hence the version bump and
	 * reopen (§7.6).
	 */
	async #applyConfigBump(
		entity_type: string,
		config: Record<string, unknown>,
		config_version: number,
	): Promise<void> {
		const state = this.#entities[entity_type];
		if (!state || !this.#db) return;

		// Purge the local index for this type BEFORE the reopen — the old
		// documents were tokenized against the old schema.
		await this.#purgeEntityIndex(entity_type);
		await idbDeleteByPrefix(this.#db, 'entities', `${entity_type}/`);

		const table = this.#tables[entity_type];
		const schema = flattenSearchSchema(config ?? table?.index_schema);
		state.schema = schema;
		// A server config version bump carries `index_schema` only; carried paths
		// come from the local table definition, so re-read them rather than
		// letting a stale copy survive a reindex.
		state.carried_fields = table?.carried_fields ?? state.carried_fields;
		state.index_paths = indexPathsFor(schema);
		state.client_type = defineClientType({
			entity_type,
			schema,
			primary_key: state.primary_key,
			primary_key_type: table?.primary_key_type,
			field_options: table?.search_options,
		});
		state.config_version = config_version;
		state.start_updated_at = undefined;
		state.end_updated_at = undefined;
		state.synced = false;

		// Reopen at the version the new `config_version` asks for, reconciling the
		// `docs` indexes, and drop the dictionary cache built from the old tokens.
		await this.#reconcileSearchDatabase();
		this.#store?.clearDictionaryCache();

		if (this.#db) {
			await idbPut(
				this.#db,
				'sync_meta',
				entity_type,
				this.#syncMetaFor(entity_type, state),
			);
		}
	}

	/** Delete every indexed document of one entity type. */
	async #purgeEntityIndex(entity_type: string): Promise<void> {
		if (!this.#store) return;
		const docs = await this.#store.getAllDocs(entity_type);
		if (docs.length === 0) return;
		const batch = 500;
		for (let index = 0; index < docs.length; index += batch) {
			await this.#store.applyWrites(
				docs.slice(index, index + batch).map((row) => ({
					entity_type,
					doc_id: row.doc_id,
					sparse_doc: null,
				})),
			);
		}
	}

	/**
	 * The server revoked this entity type: drop everything local for it.
	 *
	 * A denial is a permission decision, and the documents synced before it
	 * arrived are exactly what that permission was protecting — so the indexed
	 * documents and the cached entity rows both go, not just the future pages.
	 * The window is reset to "never synced" so a later re-grant backfills from
	 * scratch instead of resuming from a cursor describing documents nothing
	 * kept.
	 *
	 * Called only on the transition into denial, and cheap/idempotent anyway:
	 * both purges are single ranged operations that no-op on an empty type.
	 */
	async #purgeDeniedEntity(entity_type: string): Promise<void> {
		const state = this.#entities[entity_type];
		if (!state) return;

		await this.#purgeEntityIndex(entity_type);
		// Re-check at every await boundary, exactly as the sync loop does: a
		// wipe mid-purge has already deleted the database out from under us.
		if (this.#wiped) return;
		if (this.#db) {
			await idbDeleteByPrefix(this.#db, 'entities', `${entity_type}/`);
			if (this.#wiped) return;
		}

		state.start_updated_at = undefined;
		state.end_updated_at = undefined;
		state.synced = false;
		if (this.#db) {
			await idbPut(
				this.#db,
				'sync_meta',
				entity_type,
				this.#syncMetaFor(entity_type, state),
			);
		}
	}

	/**
	 * Whether a document may be written into this type's local mirror.
	 *
	 * False in server mode (there is no local index to write to) and false for
	 * a denied type — inserting into a mirror the server just revoked is
	 * exactly what {@link #purgeDeniedEntity} undid. REMOVALS are deliberately
	 * not gated on this: dropping a stale row from a denied mirror is always
	 * the right move.
	 */
	#acceptsLocalWrites(entity_type: string): boolean {
		const state = this.#entities[entity_type];
		return !!state && state.search_mode === 'client' && !state.denied;
	}

	/**
	 * Whether an entity row may be written to the IDB cache. Denial revokes
	 * the cache too — `get()` still answers a denied type, straight from the
	 * server, it just leaves nothing behind on disk.
	 */
	#cachesEntities(entity_type: string): boolean {
		const state = this.#entities[entity_type];
		return !!state && state.cache_enabled && !state.denied && !!this.#db;
	}

	/**
	 * The persisted `sync_meta` row for one entity type, from its in-memory
	 * state (with optional not-yet-adopted overrides for mid-page persists).
	 *
	 * IMPORTANT: start/end are persisted as-is. Coercing a never-synced
	 * `undefined` to 0 would make the next load believe the full history was
	 * already backfilled (0 is the "backfill complete" sentinel).
	 */
	#syncMetaFor(
		entity_type: string,
		state: EntitySyncState,
		overrides?: Partial<SyncMeta>,
	): SyncMeta {
		return {
			entity_type,
			search_mode: state.search_mode,
			config_version: state.config_version,
			last_synced_at: state.last_synced_at,
			start_updated_at: state.start_updated_at,
			end_updated_at: state.end_updated_at,
			server_total: state.server_total,
			...(state.denied ? { denied: true as const } : {}),
			...overrides,
		};
	}

	/**
	 * Persist the synced-window meta.
	 *
	 * The index itself needs no persisting — every document write already went
	 * through a transaction that carried its cursor with it (see `#runSync`), so
	 * this only records the in-memory refinements the page loop makes after a
	 * commit (the backfill-complete sentinel, the search mode).
	 */
	async #persistSyncState(entity_types: string[]): Promise<void> {
		if (!this.#db) return;

		const ops: {
			store: 'sync_meta';
			type: 'put';
			key: string;
			value: SyncMeta;
		}[] = [];

		for (const entity_type of entity_types) {
			const state = this.#entities[entity_type];
			if (!state) continue;

			ops.push({
				store: 'sync_meta',
				type: 'put',
				key: entity_type,
				value: this.#syncMetaFor(entity_type, state),
			});
		}

		await idbBatch(this.#db, ops);
	}

	/** Microtask-batched subscriber notification */
	#notifySubscribers(entity_types: string[]): void {
		// A wiped worker must stay silent: nothing may repaint between a
		// sign-out and the app's navigation away.
		if (this.#wiped) return;
		// Every caller is a data change (CRUD, a sync page, an external push):
		// bump the cache generation FIRST, synchronously, so the re-queries this
		// notification triggers can never be answered by a pre-change entry.
		for (const t of entity_types) {
			this.#server_search_generation.set(
				t,
				(this.#server_search_generation.get(t) ?? 0) + 1,
			);
		}
		for (const t of entity_types) this.#pending_notify.add(t);
		if (this.#notify_scheduled) return;
		this.#notify_scheduled = true;
		queueMicrotask(() => {
			this.#notify_scheduled = false;
			const types = new Set(this.#pending_notify);
			this.#pending_notify.clear();
			// Coalesce identical queries: N components watching the same list is
			// common, and running the query N times costs N IDB executions — or N
			// server round trips for a server-routed entity. One execution per
			// distinct (entity_type, query) fans out to every subscriber with its
			// own echoed token.
			const groups = new Map<string, SearchSubscriber[]>();
			for (const sub of this.#search_subscribers) {
				if (!types.has(sub.entity_type)) continue;
				const key = `${sub.entity_type}\u0000${stableStringify(sub.query)}`;
				const group = groups.get(key);
				if (group) group.push(sub);
				else groups.set(key, [sub]);
			}
			for (const subs of groups.values()) {
				// Capture the tokens BEFORE the async search: each result answers
				// the query stored right now, and the client uses the echoed token
				// to discard it if a newer push lands first.
				const tokens = subs.map((sub) => sub.query_token);
				this.list(subs[0].entity_type, subs[0].query, true).then(
					(result) => {
						subs.forEach((sub, index) => {
							if (!this.#search_subscribers.includes(sub)) return;
							try {
								sub.callback({ ...result, token: tokens[index] });
							} catch {
								// ignore
							}
						});
					},
					(error) => {
						// Surface the failure instead of leaving the subscribers silently
						// frozen; the client keeps its last-known-good results.
						const payload = searchErrorPayload(error);
						subs.forEach((sub, index) => {
							if (!this.#search_subscribers.includes(sub)) return;
							try {
								sub.callback({
									hits: [],
									count: 0,
									mode: 'server',
									token: tokens[index],
									error: payload,
								});
							} catch {
								// ignore
							}
						});
					},
				);
			}
		});
	}
}

// ---------------------------------------------------------------------------
// Expose over the worker RPC (SharedWorker and dedicated Worker)
// ---------------------------------------------------------------------------

const worker = new DatabaseWorker();
// A dedicated Worker talks over its global scope; a SharedWorker's scope has
// no `postMessage`, and talks over one port per connecting tab instead.
if (typeof (self as { postMessage?: unknown }).postMessage === 'function') {
	expose(worker, self as unknown as RpcEndpoint);
}
self.addEventListener('connect', (event) => {
	const port = (event as MessageEvent)?.ports?.[0];
	if (port) expose(worker, port);
});

/**
 * A search schema with the given dot-notation paths removed.
 *
 * Keeps `.serverOnly()` fields out of the client's index
 * schema. Returns the input untouched when there is nothing to remove, and
 * otherwise copies only the branches it descends into — the schema arrives
 * from the caller's table config and must not be mutated.
 */
export function withoutPaths(
	schema: Record<string, unknown>,
	paths: readonly string[],
): Record<string, unknown> {
	if (paths.length === 0) return schema;
	const pruned: Record<string, unknown> = { ...schema };
	for (const path of paths) {
		const segments = path.split('.');
		let container: Record<string, unknown> | undefined = pruned;
		for (let index = 0; index < segments.length - 1 && container; index++) {
			const next: unknown = container[segments[index]];
			if (!next || typeof next !== 'object' || Array.isArray(next)) {
				container = undefined;
				break;
			}
			const copy: Record<string, unknown> = { ...(next as Record<string, unknown>) };
			container[segments[index]] = copy;
			container = copy;
		}
		if (container) delete container[segments[segments.length - 1]];
	}
	return pruned;
}
