import { createSubscriber } from 'svelte/reactivity';
import { untrack } from 'svelte';
import { deepEqual } from '../equal.js';
import type { Database } from '../schema/schema.js';
import type { CreateInput } from '../schema/table.js';
import type { DatabaseClientHooks } from '../contract.js';
import type { Remote } from './database.rpc.js';
import type {
	DatabaseWorker,
	EntityChangeBatch,
	WorkerSearchResult,
} from './database.worker.js';
import { encodeSearchQuery } from '../search-query.js';
import type { SearchQueryInput, ValidSearchQuery } from '../search-query.js';
import { DelightError } from '@delightstack/utilities';
import {
	acquireWorker,
	releaseWorker,
	isWorkerShared,
	workerHolders,
} from './database.worker.init.js';
import { deleteSiblingDatabases } from './database.idb.js';
import type { FailedOperation, OutboxSnapshot, SyncState } from './database.outbox.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type TableMap = Record<string, Database.Table>;

export interface DatabaseClientConfig<T extends TableMap = TableMap> {
	/** Same table definitions used on the server — single source of truth */
	tables: T;

	/** Per-entity overrides (all optional) */
	entities?: {
		[K in keyof T]?: {
			/**
			 * Force where searches are answered.
			 *
			 * By default routing is coverage-based: local search is used once the
			 * entity's synced window covers the whole table, and the server answers
			 * until then (it has the full corpus and the correct global statistics).
			 * `'server'` opts out of local search and local syncing entirely;
			 * `'client'` opts in unconditionally, including while the window is
			 * still filling — results are then a partial-corpus answer by design.
			 */
			search_mode?: 'client' | 'server';
			/** Disable IDB cache for this entity */
			cache?: boolean;
			/**
			 * Per-entity sync ceiling — overrides the global `max_synced_docs`
			 * (`false` disables the ceiling for this entity). Applies even to a
			 * `search_mode: 'client'` entity.
			 */
			max_synced_docs?: number | false;
		};
	};

	/** IndexedDB database name — scope per org/context */
	db_name: string;

	/**
	 * Backfill ceiling, defaulting to 50 000: an entity whose server table
	 * holds more rows than this is never mirrored locally. Its backfill is
	 * deferred — sync sends cheap count-only probes instead — and its queries
	 * answer from the server, exactly as if the window were still filling.
	 * The decision is re-probed every sync run, so raising the ceiling or
	 * shrinking the table resumes the backfill automatically. A table that
	 * finished backfilling keeps syncing incrementally however large it grows;
	 * the ceiling prevents the big download, it never evicts a finished index.
	 *
	 * `false` disables the ceiling globally. Entities explicitly forced
	 * `search_mode: 'client'` ignore the default and the global value — only
	 * their own `max_synced_docs` caps them.
	 */
	max_synced_docs?: number | false;

	/** Whether the app is in dev mode (uses regular Worker instead of SharedWorker) */
	dev?: boolean;

	/**
	 * `fetch` implementation used when no web worker is available (SSR).
	 * Pass the `fetch` from your SvelteKit load event so server-side calls
	 * carry the original request's cookies and auth context. Ignored on the
	 * client once the worker has initialized.
	 *
	 * ```ts
	 * // +layout.ts
	 * export const load: LayoutLoad = async ({ fetch }) => {
	 *   const db = new DatabaseClient({ tables, db_name, fetch });
	 *   await db.init();
	 *   return { db };
	 * };
	 * ```
	 */
	fetch?: typeof globalThis.fetch;

	/**
	 * Headers sent on every HTTP request the client makes: the worker's
	 * requests (reads, writes, sync, the offline queue, background refreshes),
	 * requests through `fetch` above, and `uploadImage`. A header a request
	 * sets itself wins.
	 *
	 * The intended use is naming the org, so two tabs on two different orgs
	 * each reach their own (cookies are shared by every tab):
	 *
	 * ```ts
	 * new DatabaseClient({ tables, db_name: `app:${org_id}`, headers: { 'Org-ID': org_id } });
	 * ```
	 *
	 * Tabs on the same `db_name` share one worker, and every `init()` replaces
	 * the headers it sends, so keep them the same for one `db_name`.
	 */
	headers?: Record<string, string>;

	/**
	 * Hooks for external integration — the client half of the
	 * database ↔ websocket contract (see `DatabaseClientHooks`).
	 * `@delightstack/websocket` supplies all four via `ws.databaseHooks()`.
	 */
	hooks?: DatabaseClientHooks;

	/**
	 * Queue every mutation durably in IndexedDB before attempting the network
	 * Off by default, because it changes what a mutation means:
	 *
	 * - `create`/`update`/`delete` resolve when the write is **queued and
	 *   applied locally**, not when the server confirms it. They no longer throw
	 *   for a rejected write — `onMutationFailed` and `db.failed` report that.
	 * - `create` returns the local projection, and mints the primary key itself.
	 *   The table's primary key must therefore be a string.
	 * - `db.pending_count`, `db.failed` and `db.sync_state` become meaningful.
	 *
	 * Enable it for a local-first app; leave it off for one where a write must
	 * be confirmed before the UI moves on.
	 */
	offline?: boolean;

	/**
	 * Called when a queued mutation is rejected and moved to the failed store.
	 *
	 * Only 4xx answers land here — everything retryable keeps retrying. This is
	 * the one sync failure a user should ever see; the conventional treatment is
	 * a toast offering `db.retryFailed(op_id)` and `db.discardFailed(op_id)`.
	 */
	onMutationFailed?: (operation: FailedOperation) => void;
}

/** Fields the server owns: never sent on a create, never patchable. */
type ManagedKey = 'id' | 'created_at' | 'updated_at';

/**
 * Top-level fields of `T` declared `.readonly()` (the primary key among them).
 * A table typed only as `Database.Table` (its fields erased, as a table built
 * by a helper that returns the base type is) has no known readonly fields:
 * without this check every key would read as readonly and no patch would type.
 */
type ReadonlyKeys<T extends Database.Table> = string extends keyof T['_']
	? never
	: {
			[K in keyof T['_']]: T['_'][K] extends { _: { readonly: true } } ? K : never;
		}[keyof T['_']];

// Defined with the schema types so `DatabaseServer`'s stub types can share it
// without depending on this Svelte module.
export type { CreateInput };

/**
 * A patch value: plain objects may be partial at any depth (the server
 * deep-merges them into the stored row); arrays and binary values replace
 * whole.
 */
type DeepPartial<V> = V extends readonly unknown[] | Uint8Array | ArrayBuffer | Date
	? V
	: V extends object
		? { [K in keyof V]?: DeepPartial<V[K]> }
		: V;

/**
 * What `db.update()` accepts: any subset of the writable fields, nested
 * objects included. `id`, `created_at`, `updated_at` and `.readonly()`
 * fields are typed `never` — the server owns them.
 */
export type UpdatePatch<T extends Database.Table> = {
	[K in Exclude<keyof Database.Entity<T>, ManagedKey | ReadonlyKeys<T>>]?: DeepPartial<
		Database.Entity<T>[K]
	>;
} & {
	[K in ManagedKey | ReadonlyKeys<T>]?: never;
};

export interface SearchHit<
	T extends Database.Table = Database.Table,
	Doc = Database.SearchEntity<T>,
> {
	id: string;
	document: Doc;
	score: number;
	/**
	 * With `highlight` on the query: a snippet of each matching field and the
	 * `[start, end)` offsets of the matched words in it, for rendering marks.
	 */
	highlights?: Record<string, { text: string; ranges: [number, number][] }>;
}

export interface SearchResult<
	T extends Database.Table = Database.Table,
	Doc = Database.SearchEntity<T>,
> {
	hits: SearchHit<T, Doc>[];
	/** Convenience — just the documents, in hit order. */
	items: Doc[];
	count: number;
	/** Which side answered — the live routing decision for this result. */
	mode: 'client' | 'server';
}

/**
 * Lifecycle of a reactive handle ({@link EntityHandle}, {@link ListHandle},
 * {@link EntityState}):
 * - `'loading'` — no data has arrived yet.
 * - `'refreshing'` — a re-query is in flight; the previous data stays visible.
 * - `'ready'` — the shown data answers the current query.
 * - `'error'` — the last operation failed; `error` holds it, and any previous
 *   data stays visible (last-known-good).
 */
export type HandleStatus = 'loading' | 'refreshing' | 'ready' | 'error';

/**
 * Lifecycle of a {@link DatabaseClient}:
 * - `'idle'` — not initialized (SSR, or before `init()` / after `destroy()`).
 * - `'initializing'` — `init()` is in flight.
 * - `'ready'` — the client is usable. Note the background initial sync may
 *   still be running — that's the orthogonal `syncing`/`synced` pair.
 * - `'error'` — the last `init()` failed; `error` holds why. Call `init()`
 *   again to retry.
 * - `'signed_out'` — `signOut()` wiped local data; the client is inert until
 *   the next `init()`.
 */
export type DatabaseStatus = 'idle' | 'initializing' | 'ready' | 'error' | 'signed_out';

/** Whether a value is a plain record (not an array, binary, a date…). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

/**
 * The fields of `next` that differ from `base`, as a patch the server's deep
 * merge applies: nested records recurse, arrays and other values replace, and
 * a field `next` dropped becomes `null` (a deep merge cannot express "remove"
 * otherwise). `skip` names top-level fields the server owns.
 */
function diffPatch(
	next: Record<string, unknown>,
	base: Record<string, unknown>,
	skip: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
	const patch: Record<string, unknown> = {};
	for (const key of new Set([...Object.keys(next), ...Object.keys(base)])) {
		if (skip.has(key)) continue;
		const value = next[key];
		const previous = base[key];
		if (value == null && previous == null) continue;
		if (deepEqual(value, previous)) continue;
		if (isPlainObject(value) && isPlainObject(previous)) {
			const nested = diffPatch(value, previous);
			if (Object.keys(nested).length > 0) patch[key] = nested;
			continue;
		}
		patch[key] = value === undefined ? null : value;
	}
	return patch;
}

/**
 * Fold a newer server row into a working value that has unsaved edits. A field
 * the user has not touched (still equal to `previous`, the server row the edit
 * started from) takes `incoming`'s value; a field the user changed keeps the
 * edit. Nested records are compared field by field the same way.
 */
function mergeServerRow(
	working: Record<string, unknown>,
	previous: Record<string, unknown>,
	incoming: Record<string, unknown>,
): Record<string, unknown> {
	const merged: Record<string, unknown> = {};
	for (const key of new Set([
		...Object.keys(working),
		...Object.keys(previous),
		...Object.keys(incoming),
	])) {
		const value = working[key];
		const before = previous[key];
		const next = incoming[key];
		let result: unknown;
		if (deepEqual(value, before)) result = next;
		else if (isPlainObject(value) && isPlainObject(before) && isPlainObject(next)) {
			result = mergeServerRow(value, before, next);
		} else result = value;
		if (result !== undefined) merged[key] = result;
	}
	return merged;
}

/**
 * Deep-merge `patch` into `row` the way the server merges a patch: plain
 * records key by key, anything else (arrays, binary values, `null`) replaces,
 * and `undefined` leaves the field alone. Returns a new object.
 */
function mergePatch(
	row: Record<string, unknown>,
	patch: Record<string, unknown>,
): Record<string, unknown> {
	const merged: Record<string, unknown> = { ...row };
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined) continue;
		// An own `__proto__` key (from JSON) would reassign the prototype.
		if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
		const current = merged[key];
		merged[key] =
			isPlainObject(current) && isPlainObject(value) ? mergePatch(current, value) : value;
	}
	return merged;
}

/** Parse a failed API response into a DelightError. */
async function errorFromResponse(
	response: Response,
	fallback_message?: string,
): Promise<DelightError> {
	const body = (await response.json().catch(() => null)) as {
		message?: string;
		status?: number;
		code?: string;
		detail?: string;
	} | null;
	return new DelightError({
		message: body?.message ?? fallback_message ?? response.statusText,
		status: body?.status ?? response.status,
		code: body?.code,
		detail: body?.detail,
	});
}

// ---------------------------------------------------------------------------
// EntityState — reactive per-entity wrapper
// ---------------------------------------------------------------------------

export class EntityState<
	T extends Database.Table = Database.Table,
	EntityType extends string = string,
> {
	readonly entity_type: EntityType;
	#id: string | number | undefined;
	#worker: Remote<DatabaseWorker> | null;
	#fetch: typeof globalThis.fetch | undefined;
	/** See the `wrapFetch` option. */
	#wrap_fetch: ((fetch: typeof globalThis.fetch) => typeof globalThis.fetch) | undefined;
	#primary_key: string;
	/**
	 * Called by `load()` to decide whether to prefer a main-thread fetch
	 * over the worker's IDB-backed read. Wired by `DatabaseClient.entity`
	 * to `() => !db.hydrated` — before hydration we want fresh data (and
	 * SvelteKit's fetch cache); after, we want the worker's IDB cache.
	 */
	#prefer_fetch?: () => boolean;

	/**
	 * Called by `load()` on the worker path to decide whether the worker's
	 * safety-net stale refresh should be skipped. Wired to the app's
	 * `hooks.isLive` so we skip redundant fetches while a websocket is
	 * pushing changes in.
	 */
	#skip_background_refresh?: () => boolean;
	#onChange?: (event: {
		type: 'create' | 'update' | 'delete';
		id: string | number;
		data?: Record<string, unknown>;
	}) => void;
	/**
	 * Wired by `DatabaseClient.entity` to the client's sign-out freeze. While
	 * it returns `true`, no in-flight load or background refresh may touch
	 * reactive state — the displayed values must stay exactly as they are.
	 */
	#frozen?: () => boolean;
	/** Resolves the worker at call time (see the `getWorker` option). */
	#get_worker?: () => Remote<DatabaseWorker> | null;
	/** The owning client's `init()` (see the `whenReady` option). */
	#when_ready?: () => Promise<void> | null;
	#subscriber: () => void;
	/** The load in flight — a concurrent `load()` joins it. */
	#load_promise: Promise<Database.Entity<T> | undefined> | null = null;
	/**
	 * Bumped by {@link rescope}: a load or save that started before it belongs
	 * to the previous scope and must not write its result back.
	 */
	#generation = 0;
	/** Set by {@link rescope}: the next read starts a load. */
	#reload_on_read = false;

	#value = $state({} as Database.Entity<T>);
	#server_value = $state.raw<Database.Entity<T> | undefined | null>();
	#saving = $state(false);
	#loading = $state(false);
	#loaded = $state(false);
	/** The last load found no row (a 404) — an answer, not a pending load. */
	#missing = $state(false);
	#error = $state.raw<unknown>(null);

	#has_changes = $derived.by(() => {
		if (!this.#server_value) return false;
		return !deepEqual(this.#value, this.#server_value);
	});

	/** Passed to `worker.get`: called when a background refresh brings a newer row. */
	#on_refresh = (fresh: Record<string, unknown>) => {
		// A refresh landing after a sign-out freeze must not repaint anything.
		if (this.#frozen?.()) return;
		this.#takeServerRow(fresh);
	};

	/**
	 * Adopt a newer server row. Without unsaved edits the working value becomes
	 * the row. With them, fields the user has not touched take the row's value
	 * and edited fields stay: otherwise `save()`, which sends the difference
	 * from `server_value`, would send another client's change back with the
	 * old value.
	 */
	#takeServerRow(fresh: Record<string, unknown>): void {
		// Read `has_changes` before mutating `#server_value`, otherwise the
		// derived would compare the stale `#value` against the incoming
		// server row and incorrectly conclude there are unsaved edits.
		const had_changes = untrack(() => this.#has_changes);
		const previous = untrack(() => this.#server_value) as Record<string, unknown> | null;
		if (had_changes && previous) {
			const working = untrack(
				() => $state.snapshot(this.#value) as Record<string, unknown>,
			);
			this.#server_value = fresh as Database.Entity<T>;
			this.#value = mergeServerRow(working, previous, fresh) as Database.Entity<T>;
			return;
		}
		this.#server_value = fresh as Database.Entity<T>;
		this.#value = fresh as Database.Entity<T>;
	}

	/** The current local state (editable). Always non-null — initialized from initial_data. */
	get value(): Database.Entity<T> {
		this.#subscriber();
		return this.#value;
	}

	set value(v: Database.Entity<T>) {
		this.#value = v;
	}

	/** Last confirmed server state */
	get server_value(): Database.Entity<T> | undefined | null {
		this.#subscriber();
		return this.#server_value;
	}

	/** Whether local differs from server */
	get has_changes(): boolean {
		this.#subscriber();
		return this.#has_changes;
	}

	/** Whether a save is in progress */
	get saving(): boolean {
		return this.#saving;
	}

	/** Whether entity is being fetched */
	get loading(): boolean {
		return this.#loading;
	}

	/** Whether entity has been fetched at least once */
	get loaded(): boolean {
		this.#subscriber();
		return this.#loaded;
	}

	/**
	 * Last error from `load`, `save`, or `delete`. Cleared on the next
	 * successful operation of the same kind. Bind in templates:
	 * `{#if entity.error} <Alert>{entity.error.message}</Alert> {/if}`.
	 */
	get error(): unknown {
		return this.#error;
	}

	/**
	 * Where the entity is in its lifecycle — see {@link HandleStatus}. A load
	 * that found no row settles as `'ready'` with `server_value === null` and
	 * `loaded` still `false`.
	 */
	get status(): HandleStatus {
		this.#subscriber();
		if (this.#error) return 'error';
		const settled = this.#loaded || this.#missing;
		if (this.#loading || this.#saving) return settled ? 'refreshing' : 'loading';
		return settled ? 'ready' : 'loading';
	}

	/** Entity ID */
	get id(): string | number | undefined {
		return this.#id;
	}

	#form: T['form'];

	/**
	 * The table's form helpers for this entity: `form.field.<name>` gives
	 * spreadable input props (`<Input {...person.form.field.email} />`) and
	 * `form.schema` is a Standard Schema validator. Pass the entity itself to
	 * the components `<Form entity={person}>` and spread the field props —
	 * values, validation, saving, and submit state are wired automatically.
	 *
	 * Populated when the entity is created via `DatabaseClient.entity()`;
	 * standalone-constructed EntityStates only have it if `form` was passed.
	 */
	get form(): T['form'] {
		return this.#form;
	}

	/** Timestamp (epoch ms) when entity was created */
	get created_at(): number | undefined {
		return (this.#value as Record<string, unknown>).created_at as number | undefined;
	}

	/** Timestamp (epoch ms) when entity was last updated */
	get updated_at(): number | undefined {
		return (this.#value as Record<string, unknown>).updated_at as number | undefined;
	}

	constructor(
		entity_type: EntityType,
		id: string | number | undefined,
		options?: {
			worker?: Remote<DatabaseWorker> | null;
			/**
			 * `fetch` used on SSR / pre-init when no worker is available.
			 * Typically supplied by `DatabaseClient` from its config so that
			 * server-side requests carry the original request's auth context.
			 */
			fetch?: typeof globalThis.fetch;
			/**
			 * Applied to a per-call `load({ fetch })`, so it carries what the
			 * configured `fetch` does (`DatabaseClient` adds its `headers`).
			 */
			wrapFetch?: (fetch: typeof globalThis.fetch) => typeof globalThis.fetch;
			/**
			 * Starting value for the entity's local state.
			 *
			 * When passed together with an `id` it's also treated as the
			 * authoritative server state — `server_value` is seeded and
			 * `loaded` is set to `true`, so the first reactive read does
			 * *not* trigger an auto-load. This is the right shape for SSR
			 * hydration (pass the entity fetched in `+page.ts`). For
			 * create-new-entity forms (no id), it's used as a scratch
			 * starting point and no loaded-state is implied.
			 */
			initial_data?: Partial<Database.Entity<T>>;
			primary_key?: string;
			/**
			 * Invoked by `load()` to decide whether to prefer the main-thread
			 * fetch over the worker's IDB-backed read. See
			 * `DatabaseClient.entity` for the default wiring.
			 */
			prefer_fetch?: () => boolean;
			/**
			 * Invoked by `load()` on the worker path to skip the worker's
			 * safety-net stale refresh. Typically wired to the app's
			 * `hooks.isLive` (websocket connection state).
			 */
			skip_background_refresh?: () => boolean;
			/**
			 * Invoked before applying any async result. `true` (sign-out
			 * freeze) drops the result so displayed values never change.
			 */
			frozen?: () => boolean;
			/**
			 * Resolves the worker when it is needed rather than at construction,
			 * so an instance created before `init()` finished still writes
			 * through the worker afterwards. Takes precedence over `worker`.
			 */
			getWorker?: () => Remote<DatabaseWorker> | null;
			/**
			 * The owning client's in-flight `init()` (or `null` when there is
			 * nothing to wait for). Loads, saves and deletes wait for it, so
			 * nothing reaches the worker before its tables are registered.
			 */
			whenReady?: () => Promise<void> | null;
			onChange?: (event: {
				type: 'create' | 'update' | 'delete';
				id: string | number;
				data?: Record<string, unknown>;
			}) => void;
			/**
			 * The table's form helpers (spreadable per-field input props and a
			 * Standard Schema validator). Wired by `DatabaseClient.entity` from
			 * the table config so a page needs only the entity to build a form.
			 */
			form?: T['form'];
		},
	) {
		this.entity_type = entity_type;
		this.#id = id;
		this.#worker = options?.worker ?? null;
		this.#form = options?.form as T['form'];
		this.#fetch = options?.fetch;
		this.#wrap_fetch = options?.wrapFetch;
		this.#primary_key = options?.primary_key ?? 'id';
		this.#prefer_fetch = options?.prefer_fetch;
		this.#skip_background_refresh = options?.skip_background_refresh;
		this.#frozen = options?.frozen;
		this.#get_worker = options?.getWorker;
		this.#when_ready = options?.whenReady;
		this.#onChange = options?.onChange;
		this.#value = (options?.initial_data ?? {}) as Database.Entity<T>;

		// SSR / hydration seed: if an existing entity is constructed with
		// data in hand, treat it as the current server truth so we skip a
		// redundant load and `has_changes` works from the first edit.
		if (id !== undefined && options?.initial_data) {
			this.#server_value = options.initial_data as Database.Entity<T>;
			this.#loaded = true;
		}

		const subscribe = createSubscriber(() => {
			// Auto-load when first subscribed
			if (!this.#loaded && !this.#loading && this.#id) {
				this.load();
			}
		});
		this.#subscriber = () => {
			subscribe();
			if (!this.#reload_on_read) return;
			this.#reload_on_read = false;
			// Deferred: a read can happen inside `$derived`, where the state
			// writes `load()` makes are not allowed.
			queueMicrotask(() => void this.load());
		};
	}

	/**
	 * Called by the owning client after `setScope()` or a second `init()`. The
	 * row (and any unsaved edit of it) belongs to the previous scope: clear it,
	 * and load again on the next read.
	 * @internal
	 */
	rescope(): void {
		this.#generation++;
		this.#load_promise = null;
		this.#value = {} as Database.Entity<T>;
		this.#server_value = undefined;
		this.#loading = false;
		this.#loaded = false;
		this.#missing = false;
		this.#error = null;
		if (this.#id !== undefined) this.#reload_on_read = true;
	}

	/**
	 * Save changes to server. Creates if no ID, updates otherwise.
	 * Concurrent calls are queued: each save runs after the previous one
	 * settles (and snapshots its data at that point), so a save issued while
	 * another is in flight is never silently dropped.
	 */
	async save(changes?: Partial<Database.Entity<T>>): Promise<this> {
		const run = this.#save_chain
			.catch(() => {
				// A failed previous save must not poison the queue — its caller
				// already received the rejection
			})
			.then(() => this.#performSave(changes));
		this.#save_chain = run;
		return run;
	}

	/** Promise chain serializing save() calls */
	#save_chain: Promise<unknown> = Promise.resolve();

	async #performSave(changes?: Partial<Database.Entity<T>>): Promise<this> {
		this.#saving = true;
		const generation = this.#generation;
		try {
			const worker = await this.#resolveWorker(true);
			// What the user saw when this save began. After the save, the server's
			// value is taken only for fields still equal to this — anything typed
			// since stays.
			const sent = untrack(() => $state.snapshot(this.#value) as Record<string, unknown>);
			const base = untrack(() => this.#server_value) as Record<string, unknown> | null;
			let data_to_save: Record<string, unknown>;
			/** Whether `data_to_save` is a diff of `sent` rather than all of it. */
			let diffed = false;
			if (changes) {
				data_to_save = changes as Record<string, unknown>;
			} else if (this.#id && base) {
				diffed = true;
				// Only what this form changed: a full snapshot would write back
				// every field as it was at load time, undoing edits other clients
				// made since. The server deep-merges the patch into its row.
				data_to_save = diffPatch(
					sent,
					base,
					new Set([this.#primary_key, 'id', 'created_at', 'updated_at']),
				);
				if (Object.keys(data_to_save).length === 0) {
					this.#error = null;
					return this;
				}
			} else {
				data_to_save = sent;
			}

			let result: Database.Entity<T>;
			if (!this.#id) {
				// No ID — create new entity
				const raw = (await worker
					.create(this.entity_type, data_to_save as Record<string, unknown>)
					.catch((error) => {
						throw DelightError.fromWorker(error) ?? error;
					})) as Record<string, unknown>;
				result = raw as Database.Entity<T>;
				// Update ID from server response using configured primary key
				const pk = raw[this.#primary_key] as string | number;
				this.#id = pk;
				// Fire change hook — owners (e.g. DatabaseClient) rekey their
				// caches and invalidate other readers off this event.
				this.#onChange?.({ type: 'create', id: pk, data: raw });
			} else {
				// Has ID — update existing entity
				const [raw, queued] = await Promise.all([
					worker
						.update(this.entity_type, this.#id, data_to_save as Record<string, unknown>)
						.catch((error) => {
							throw DelightError.fromWorker(error) ?? error;
						}) as Promise<Record<string, unknown>>,
					// Read alongside the update, so it describes the path that
					// update took.
					diffed ? worker.offline_enabled().catch(() => false) : false,
				]);
				// With the offline queue on, the answer is the worker's local
				// projection, not the server's row, and without a cached row it
				// lacks every field the patch and the search index do not hold.
				// The value the patch was taken from has them.
				result = (queued ? mergePatch(sent, raw) : raw) as Database.Entity<T>;
				// Fire change hook
				this.#onChange?.({ type: 'update', id: this.#id, data: raw });
			}

			// The scope changed while the request was in flight: the answer
			// describes a row this instance no longer shows.
			if (generation !== this.#generation) return this;
			// Fields edited while the request was in flight keep the edit; every
			// other field takes the server's answer.
			const current = untrack(
				() => $state.snapshot(this.#value) as Record<string, unknown>,
			);
			const merged: Record<string, unknown> = { ...(result as Record<string, unknown>) };
			for (const key of new Set([...Object.keys(current), ...Object.keys(sent)])) {
				if (deepEqual(current[key], sent[key])) continue;
				if (key in current) merged[key] = current[key];
				else delete merged[key];
			}
			this.#server_value = result;
			this.#value = merged as Database.Entity<T>;
			this.#loaded = true;
			this.#missing = false;
			this.#error = null;
		} catch (error) {
			this.#error = error;
			throw error;
		} finally {
			this.#saving = false;
		}
		return this;
	}

	/**
	 * Fetch fresh data from the server.
	 *
	 * Picks its read path automatically:
	 *
	 * - **No worker (SSR / pre-init):** uses the configured `fetch` — on
	 *   the server this is SvelteKit's scoped fetch, so the response is
	 *   recorded for reuse during client hydration.
	 * - **Worker + pre-hydration (initial page load / refresh):** fetches
	 *   on the main thread (hits SvelteKit's hydration cache, so no new
	 *   network request), then pushes the result into the worker's IDB +
	 *   search index via `applyExternalChange`. Subsequent reads hit IDB.
	 * - **Worker + post-hydration (client-side navigation):** delegates to
	 *   `worker.get` which serves from IDB, falling back to the server
	 *   behind the scenes — fastest path for nav-heavy flows.
	 *
	 * Pass `{ force_refresh: true }` to skip IDB on the worker path. A
	 * per-call `fetch` override is accepted but rarely needed.
	 */
	async load(options?: {
		force_refresh?: boolean;
		fetch?: typeof globalThis.fetch;
	}): Promise<Database.Entity<T> | undefined> {
		if (!this.#id || this.#frozen?.()) {
			return (this.#server_value ?? undefined) as Database.Entity<T> | undefined;
		}
		// A second caller while a load is in flight gets the same answer, not
		// an early `undefined`.
		if (this.#load_promise) return this.#load_promise;
		const run = this.#performLoad(options).finally(() => {
			if (this.#load_promise === run) this.#load_promise = null;
		});
		this.#load_promise = run;
		return run;
	}

	async #performLoad(options?: {
		force_refresh?: boolean;
		fetch?: typeof globalThis.fetch;
	}): Promise<Database.Entity<T> | undefined> {
		const id = this.#id as string | number;
		const generation = this.#generation;
		this.#loading = true;
		try {
			let data: Database.Entity<T> | undefined;
			let missing = false;
			const per_call = options?.fetch;
			const fetchFn =
				(per_call && (this.#wrap_fetch?.(per_call) ?? per_call)) ??
				this.#fetch ??
				globalThis.fetch;
			const worker = await this.#resolveWorker(false);

			// No worker means SSR / pre-init — we have to use the main-thread
			// fetch. With a worker: prefer the main-thread fetch before the
			// app has hydrated (so the SSR response is reused via SvelteKit's
			// fetch cache), otherwise go through the worker's IDB cache. A
			// `force_refresh: true` always goes through the worker so it
			// bypasses IDB cleanly.
			const force_refresh = options?.force_refresh === true;
			const prefer_main_thread = this.#prefer_fetch?.() ?? false;
			const use_fetch_path = !worker || (!force_refresh && prefer_main_thread);

			if (use_fetch_path) {
				const response = await fetchFn(`/api/${this.entity_type}/${id}`);
				if (response.status === 404) {
					missing = true;
				} else if (!response.ok) {
					throw await errorFromResponse(response);
				} else {
					data = (await response.json()) as Database.Entity<T>;
					if (worker && data) {
						// Seed the worker's IDB + search index so client-side nav reads
						// back from cache. Fire-and-forget: the worker's port delivers
						// messages in order, so a later `worker.get` still sees the
						// seed — awaiting would put a worker RPC + IDB write on the
						// first-paint critical path for a pure cache-warm side effect.
						void worker
							.applyExternalChange(
								this.entity_type,
								'update',
								id,
								data as unknown as Record<string, unknown>,
								undefined,
								// This client read the row itself, so it belongs in the cache.
								true,
							)
							.catch(() => {});
					}
				}
			} else if (worker) {
				const skip_bg_refresh = this.#skip_background_refresh?.() ?? false;
				// `undefined` is the worker's 404; every other failure rejects.
				data = (await worker.get(
					this.entity_type,
					id,
					options?.force_refresh,
					// Only a background refresh calls it: none, no callback to register.
					skip_bg_refresh ? undefined : this.#on_refresh,
					skip_bg_refresh,
				)) as Database.Entity<T> | undefined;
				missing = data === undefined;
			}

			// A sign-out freeze landed while the request was in flight — the
			// result (and even the loading→ready transition) must not repaint.
			if (this.#frozen?.() || generation !== this.#generation) {
				return (this.#server_value ?? undefined) as Database.Entity<T> | undefined;
			}
			if (data) {
				this.#takeServerRow(data as Record<string, unknown>);
				this.#loaded = true;
				this.#missing = false;
			} else if (missing) {
				this.#server_value = null;
				this.#missing = true;
			}
			this.#error = null;
		} catch (error) {
			if (!this.#frozen?.() && generation === this.#generation) {
				this.#error = DelightError.fromWorker(error) ?? error;
			}
		} finally {
			if (!this.#frozen?.() && generation === this.#generation) this.#loading = false;
		}
		return (this.#server_value ?? undefined) as Database.Entity<T> | undefined;
	}

	/** Delete this entity from the server. */
	async delete(): Promise<void> {
		if (!this.#id) return;
		try {
			const worker = await this.#resolveWorker(true);
			await worker.delete(this.entity_type, this.#id);
		} catch (error) {
			const wrapped = DelightError.fromWorker(error) ?? error;
			this.#error = wrapped;
			throw wrapped;
		}
		this.#error = null;
		// Fire change hook — owners (e.g. DatabaseClient) drop cache entries
		// and invalidate other readers off this event.
		this.#onChange?.({ type: 'delete', id: this.#id });
		// Clear local state
		this.#value = {} as Database.Entity<T>;
		this.#server_value = null;
	}

	/**
	 * Apply a fresh copy of the server-side entity from an external source
	 * (e.g. a websocket push routed through `DatabaseClient`). Mirrors the
	 * refresh-proxy behavior: always updates `server_value`; with unsaved
	 * local changes, only the fields the user has not edited take the new
	 * values, so a live push doesn't clobber an open edit form.
	 */
	applyExternalUpdate(data: Record<string, unknown>): void {
		this.#takeServerRow(data);
		this.#loaded = true;
		this.#error = null;
	}

	/**
	 * Drop local state in response to an external delete (e.g. the entity
	 * was removed in another tab). Pair with a route redirect in the
	 * component if the page only makes sense when the entity exists.
	 */
	applyExternalDelete(): void {
		this.#server_value = null;
		this.#value = {} as Database.Entity<T>;
		this.#error = null;
	}

	/** Discard local changes, revert to server_value. */
	reset(): void {
		if (this.#server_value) {
			this.#value = structuredClone(
				$state.snapshot(this.#server_value),
			) as Database.Entity<T>;
		}
	}

	/** Clean snapshot of the current value. */
	toJSON(): Database.Entity<T> {
		return $state.snapshot(this.#value) as Database.Entity<T>;
	}

	/**
	 * The worker, once the owning client's `init()` has settled. `strict`
	 * (writes) rethrows a failed init and throws when there is no worker at
	 * all; otherwise (loads) a failed init falls through and `null` means "use
	 * the fetch path".
	 */
	async #resolveWorker(strict: true): Promise<Remote<DatabaseWorker>>;
	async #resolveWorker(strict: false): Promise<Remote<DatabaseWorker> | null>;
	async #resolveWorker(strict: boolean): Promise<Remote<DatabaseWorker> | null> {
		const ready = this.#when_ready?.();
		if (ready) {
			try {
				await ready;
			} catch (error) {
				if (strict) throw DelightError.fromWorker(error) ?? DelightError.from(error);
			}
		}
		const worker = this.#get_worker ? this.#get_worker() : this.#worker;
		if (!worker && strict) {
			throw new DelightError({
				message:
					'Worker not available. Call `await db.init()` first or provide fetch option for SSR.',
				status: 503,
				code: 'worker_unavailable',
			});
		}
		return worker;
	}
}

// ---------------------------------------------------------------------------
// EntityHandle — reactive read handle for a single entity
// ---------------------------------------------------------------------------

/**
 * Dependencies EntityHandle needs from the owning DatabaseClient. Passed in
 * so the handle stays decoupled from client internals while reusing the
 * version-invalidation and worker plumbing.
 */
interface EntityHandleDeps {
	getWorker: () => Remote<DatabaseWorker> | null;
	/**
	 * The client's in-flight (or settled) `init()`, or `null` when `init()`
	 * has never been called — same contract as {@link ListHandleDeps.whenReady}:
	 * `getWorker()` returns the worker before its tables are registered, and a
	 * `get` issued in that window is rejected with `Unknown entity type`.
	 */
	whenReady?: () => Promise<void> | null;
	fetch?: typeof globalThis.fetch;
	trackVersion: (entity_type: string, id: string | number) => void;
	/** Called when the worker's background refresh of this row brings a newer one. */
	onRefresh: (entity_type: string, id: string | number) => void;
	/** Skip the worker's safety-net stale refresh (wired to `hooks.isLive`). */
	skipBackgroundRefresh?: () => boolean;
	/**
	 * The client's sign-out freeze. While `true`, the handle starts no fetch
	 * and applies no late-arriving result — displayed values stay put.
	 */
	isFrozen?: () => boolean;
	/** Called when the last reactive listener stops reading — drops the cache entry. */
	release: () => void;
	/** See {@link ListHandleDeps.onLive}. */
	onLive?: (live: boolean) => void;
}

/**
 * The reactive read handle returned by `db.get(type, id)` — cached per
 * `type:id`, so every call site shares one instance.
 *
 * Two ways to consume it:
 *
 * - **Reactive:** read `.value` in a template or `$derived` — the first read
 *   starts a live subscription (auto-load, updates on mutations, websocket
 *   pushes and background refreshes; tears down when the last listener stops
 *   reading). `value` is `undefined` until loaded / when not found.
 * - **Awaited:** `await db.get(type, id).load()` resolves with the entity
 *   (or `undefined` when not found). Called inside `$derived`, `load()`
 *   registers a reactive dependency first, so
 *   `$derived(await db.get(type, id).load())` re-runs on changes and always
 *   yields a non-stale value. Called from a `+page.ts` load it SSRs through
 *   the client's configured SvelteKit `fetch`; in the browser it reads
 *   through the worker (IndexedDB cache, else one request).
 *
 * The resolved/`value` object is a snapshot — it is replaced (never mutated)
 * on updates.
 */
export class EntityHandle<
	T extends Database.Table = Database.Table,
	EntityType extends string = string,
> {
	readonly entity_type: EntityType;
	readonly id: string | number;
	#deps: EntityHandleDeps;
	#subscriber: () => void;
	#effect_cleanup: (() => void) | null = null;
	/**
	 * Monotonic start-cycle token, same as ListHandle's: the deferred `#start`
	 * (see the constructor) only runs when its token is still current, and
	 * `#stop` bumps the token to cancel a pending start from a torn-down cycle.
	 */
	#start_token = 0;
	/**
	 * True between a subscribe and its deferred `#start` actually running.
	 * `live` must count this window: the owning client's cache eviction skips
	 * live handles, and a just-subscribed handle is live in every sense that
	 * matters even though its effect root doesn't exist for one more microtask.
	 */
	#start_pending = false;

	#value = $state.raw<Database.Entity<T> | undefined>(undefined);
	#status = $state<HandleStatus>('loading');
	#error = $state.raw<unknown>(null);
	/** Monotonic fetch sequence — a stale fetch must never overwrite a newer one. */
	#fetch_token = 0;
	/**
	 * Passed to `worker.get`. One function for the handle's lifetime, so the
	 * RPC registers it under one id however many times the handle refetches.
	 */
	#on_refresh = () => this.#deps.onRefresh(this.entity_type, this.id);

	/** The current entity data, or `undefined` until loaded / if not found. */
	get value(): Database.Entity<T> | undefined {
		this.#subscriber();
		return this.#value;
	}

	/** Where the handle is in its lifecycle — see {@link HandleStatus}. */
	get status(): HandleStatus {
		this.#subscriber();
		return this.#status;
	}

	/** Last error from a fetch; cleared on the next successful load. */
	get error(): unknown {
		return this.#error;
	}

	/**
	 * Whether a reactive listener currently holds the handle live (between
	 * start and stop). Read by the owning client so cache eviction never
	 * discards a handle with active subscribers.
	 */
	get live(): boolean {
		return this.#start_pending || this.#effect_cleanup !== null;
	}

	constructor(entity_type: EntityType, id: string | number, deps: EntityHandleDeps) {
		this.entity_type = entity_type;
		this.id = id;
		this.#deps = deps;
		// Deferred for the same reason as ListHandle (see its constructor):
		// `$effect.root()` created inside createSubscriber's start callback is
		// parented to the transient effect that first read the handle, and a
		// root orphaned while non-CLEAN wedges permanently — its version-watch
		// effect would never re-run. A microtask start makes the root
		// parentless from birth.
		this.#subscriber = createSubscriber(() => {
			const token = ++this.#start_token;
			this.#start_pending = true;
			queueMicrotask(() => {
				if (token !== this.#start_token) return;
				this.#start_pending = false;
				this.#start();
			});
			return () => this.#stop();
		});
	}

	/**
	 * Fetch the entity and resolve with it (`undefined` when not found).
	 *
	 * Reactive when called inside `$derived`/`$effect`/a template: the version
	 * dependency is registered synchronously before the fetch, so mutations and
	 * external changes re-run the enclosing scope. Outside reactive contexts
	 * (a `+page.ts` load, an event handler) it is a plain one-shot read.
	 */
	async load(options?: {
		force_refresh?: boolean;
	}): Promise<Database.Entity<T> | undefined> {
		// Synchronous reactive read — must happen before any await.
		this.#deps.trackVersion(this.entity_type, this.id);
		return this.#fetch(options?.force_refresh === true, true);
	}

	/** Force a re-fetch, bypassing the worker's IDB cache. */
	async refresh(): Promise<Database.Entity<T> | undefined> {
		return this.#fetch(true, true);
	}

	/**
	 * Called by the owning client after `setScope()` or a second `init()`:
	 * drop the previous scope's row, and fetch again when the handle is live.
	 * @internal
	 */
	rescope(): void {
		// A fetch still in flight for the previous scope can no longer land.
		this.#fetch_token++;
		this.#value = undefined;
		this.#status = 'loading';
		this.#error = null;
		if (this.#effect_cleanup) void this.#fetch(false, false);
	}

	#start(): void {
		if (this.#effect_cleanup) return;
		this.#deps.onLive?.(true);
		this.#effect_cleanup = $effect.root(() => {
			$effect(() => {
				// Reactive read: the entity version. Any mutation or external
				// change bumps it and re-runs this effect → fresh fetch.
				this.#deps.trackVersion(this.entity_type, this.id);
				untrack(() => {
					this.#fetch(false, false).catch(() => {
						// surfaced through `error`/`status`
					});
				});
			});
		});
	}

	/** Safe when `#start` never ran (a cancelled deferred start): the token
	 *  bump is the cancellation, and the cleanup below is null-guarded. */
	#stop(): void {
		this.#start_token++;
		this.#start_pending = false;
		if (this.#effect_cleanup) {
			this.#effect_cleanup();
			this.#effect_cleanup = null;
		}
		this.#deps.onLive?.(false);
		this.#deps.release();
	}

	async #fetch(
		force_refresh: boolean,
		rethrow: boolean,
	): Promise<Database.Entity<T> | undefined> {
		// Sign-out freeze: no new fetch may start (the client is inert).
		if (this.#deps.isFrozen?.()) return this.#value;
		// Never race the client's init(): the worker exists before its tables
		// are registered, and a `get` in that window rejects with `Unknown
		// entity type`. Nothing to await on SSR / a fetch-only client (null),
		// and a failed init resolves through so the real error surfaces.
		const ready = this.#deps.whenReady?.();
		if (ready) {
			try {
				await ready;
			} catch {
				// init() failed — let the fetch proceed and report its own error.
			}
			if (this.#deps.isFrozen?.()) return this.#value;
		}
		const token = ++this.#fetch_token;
		try {
			let data: Database.Entity<T> | undefined;
			const worker = this.#deps.getWorker();
			if (worker) {
				const skip_bg_refresh = this.#deps.skipBackgroundRefresh?.() ?? false;
				data = (await worker.get(
					this.entity_type,
					this.id,
					force_refresh,
					// Only a background refresh calls it: none, no callback to register.
					skip_bg_refresh ? undefined : this.#on_refresh,
					skip_bg_refresh,
				)) as Database.Entity<T> | undefined;
			} else if (this.#deps.fetch) {
				// SSR / pre-init: the configured fetch carries the request's auth
				// context, and SvelteKit records the response for hydration reuse.
				const response = await this.#deps.fetch(`/api/${this.entity_type}/${this.id}`);
				if (response.status === 404) {
					data = undefined;
				} else if (response.ok) {
					data = (await response.json()) as Database.Entity<T>;
				} else {
					throw await errorFromResponse(response);
				}
			}

			// A newer fetch settled first — keep its result. Same guard for a
			// sign-out freeze: a late result must not repaint the frozen handle.
			if (token !== this.#fetch_token || this.#deps.isFrozen?.()) return this.#value;
			this.#value = data;
			this.#status = 'ready';
			this.#error = null;
			return data;
		} catch (error) {
			const wrapped = DelightError.fromWorker(error) ?? error;
			if (token === this.#fetch_token && !this.#deps.isFrozen?.()) {
				this.#error = wrapped;
				this.#status = 'error';
			}
			if (rethrow) throw wrapped;
			return this.#value;
		}
	}
}

// ---------------------------------------------------------------------------
// ListHandle — reactive list/search handle
// ---------------------------------------------------------------------------

/** Baseline defaults applied to every watch. Callers override selectively. */
const DEFAULT_SEARCH_QUERY = {
	term: '',
	limit: 100,
	order: [{ field: 'updated_at', direction: 'DESC' as const }],
};

/**
 * Merge a query over the defaults. Relevance queries (a term or a vector) with
 * no explicit `order` drop the recency default so the engine's empty-order
 * path ranks by score — otherwise `updated_at DESC` would silently override
 * BM25/boost ranking.
 */
function mergeQueryDefaults<T extends Database.Table>(
	defaults: Database.SearchQuery<T>,
	q: Partial<Database.SearchQuery<T>>,
): Database.SearchQuery<T> {
	const merged = { ...defaults, ...q };
	const has_relevance = !!(merged.term as string | undefined)?.trim() || !!merged.vector;
	if (has_relevance && q.order === undefined) merged.order = [];
	return merged;
}

/** Quiet window for coalescing rapid query changes (e.g. typing) into one push */
const QUERY_DEBOUNCE_MS = 150;

export type ListQueryInit<T extends Database.Table = Database.Table> =
	| Partial<Database.SearchQuery<T>>
	| (() => Partial<Database.SearchQuery<T>>);

/**
 * Dependencies ListHandle needs from the owning DatabaseClient.
 */
interface ListHandleDeps {
	getWorker: () => Remote<DatabaseWorker> | null;
	/**
	 * The client's in-flight (or settled) `init()`, or `null` when `init()`
	 * has never been called. `getWorker()` starts returning the worker the
	 * moment the worker module loads — BEFORE `worker.init()` has registered
	 * the tables — so a query issued in that window is answered with
	 * `Unknown entity type`. Handles await this before touching the worker.
	 * `null` (SSR, or a fetch-only client) means "nothing to wait for", which
	 * is what keeps the `#listViaFetch` path from deadlocking.
	 */
	whenReady?: () => Promise<void> | null;
	fetch?: typeof globalThis.fetch;
	/**
	 * The client's sign-out freeze. While `true`, the handle runs no query and
	 * applies no late-arriving result — the displayed hits stay put.
	 */
	isFrozen?: () => boolean;
	/** Called when the last reactive listener stops reading — drops the cache entry. */
	release: () => void;
	/**
	 * Called with `true` when the handle starts its live subscription and
	 * `false` when it stops, so the client can restart live handles after a
	 * scope change.
	 */
	onLive?: (live: boolean) => void;
	/**
	 * Quiet window for coalescing rapid query changes, in ms. Defaults to
	 * {@link QUERY_DEBOUNCE_MS}; `0` sends every change immediately.
	 */
	debounce?: number;
	/**
	 * The name of the Web Lock the owning client holds for its lifetime, or
	 * `undefined` without Web Locks. The worker keeps the subscription while
	 * that lock is held (see `DatabaseWorker.subscribe`).
	 */
	clientId?: () => string | undefined;
}

/** Options for `db.list()` beyond the query itself. */
export interface ListOptions {
	/**
	 * How long, in ms, a changed query waits for further changes before
	 * re-running. The default (150ms) coalesces typing into one search; the
	 * first change after a quiet window runs at once. Use `0` for queries keyed
	 * by an id the user steps through — a thread or record viewer — so every
	 * step answers immediately instead of waiting out the quiet window. It
	 * applies to a reactive (function) query whose inputs change, and equally
	 * to edits made to a static handle's `query` object.
	 * @default 150
	 */
	debounce?: number;
}

/**
 * Compile-time guard applied to `db.list` query arguments: rejects
 * `source: 'client'` combined with `vector` (vector search is server-only).
 * Unwraps the function form of {@link ListQueryInit}.
 */
type ValidQueryInit<Q> = Q extends () => infer R
	? ValidSearchQuery<R>
	: ValidSearchQuery<Q>;

/**
 * The document shape a query yields. Only a LITERAL `sparse: false` narrows to
 * the full {@link Database.Entity} — the server answers those queries with
 * complete rows. A widened `sparse?: boolean` (a query held in a variable
 * without a literal type), or no `sparse` at all, keeps the sparse projection.
 * Unwraps the function form of {@link ListQueryInit}.
 */
export type ListDocument<T extends Database.Table, Q> = (
	Q extends () => infer R ? R : Q
) extends { sparse: false }
	? Database.Entity<T>
	: Database.SearchEntity<T>;

/**
 * The reactive list/search handle returned by `db.list(type, query)`.
 *
 * Read `hits`/`items`/`count` in a template or `$derived` — the first read
 * starts a live worker subscription that re-runs the query whenever the index
 * changes, and tears down when the last listener stops reading. `query` is a
 * live reactive object (`posts.query.term = 'x'` re-queries automatically),
 * or pass a function to drive the query from other reactive state.
 *
 * For a one-shot list, `await db.list(type, query).load()` resolves with a
 * {@link SearchResult} and never starts a subscription — including on SSR,
 * where it answers via the configured `fetch`.
 *
 * `Doc` is the document shape the query yields — the sparse projection, or the
 * full entity when the query literal carries `sparse: false`. `db.list` infers
 * it via {@link ListDocument}; it is never written by hand.
 */
export class ListHandle<
	T extends Database.Table = Database.Table,
	EntityType extends string = string,
	Doc = Database.SearchEntity<T>,
> {
	readonly entity_type: EntityType;
	#deps: ListHandleDeps;
	#subscriber_id: string | null = null;
	/**
	 * The worker `#subscriber_id` lives on. Unsubscribing goes there, never to
	 * whatever worker the client has now: mid-switch that is none, or the new
	 * scope's, where the id means nothing (or another tab's subscription).
	 */
	#subscriber_worker: Remote<DatabaseWorker> | null = null;
	/** The `worker.subscribe` call in flight, for {@link detachWorker}. */
	#subscribing: Promise<string> | null = null;
	#init_promise: Promise<void> | null = null;
	#subscriber: () => void;
	#destroyed = false;
	#effect_cleanup: (() => void) | null = null;
	/**
	 * Monotonic start-cycle token. `createSubscriber`'s start callback defers
	 * `#start` to a microtask (see the constructor); `#stop` bumps this so a
	 * pending deferred start belonging to an already-torn-down cycle is
	 * dropped instead of resurrecting the handle.
	 */
	#start_token = 0;
	/** See {@link EntityHandle}'s field of the same name — feeds {@link live}. */
	#start_pending = false;
	#reactive_query: (() => Partial<Database.SearchQuery<T>>) | null = null;
	#defaults: Database.SearchQuery<T>;
	#push_timer: ReturnType<typeof setTimeout> | null = null;
	#last_push_at = 0;
	/**
	 * JSON of the query most recently SENT anywhere (subscribe, subscription
	 * update, or a one-shot run) — `null` before anything has been sent. The
	 * query watcher compares against this instead of skipping its first run:
	 * a reactive query function whose value changes between handle
	 * construction and the first effect flush used to have exactly that
	 * change swallowed by the first-run skip, leaving the worker subscription
	 * serving the constructor-time query forever (no re-query ever fired for
	 * a server-routed entity, since those get no local-write notifications).
	 */
	#sent_query: string | null = null;
	/**
	 * Monotonic query sequence. Every push (subscription update or manual
	 * refresh) claims the next token; the worker echoes it back with the
	 * result, and any result older than the newest one already applied is
	 * discarded — a slow query can never overwrite a newer one's results.
	 */
	#push_token = 0;
	/** The token of the newest result applied to `#hits`. */
	#delivered_token = 0;

	#hits = $state.raw<SearchHit<T, Doc>[]>([]);
	#items = $derived<Doc[]>(this.#hits.map((h) => h.document));
	#count = $state(0);
	#status = $state<HandleStatus>('loading');
	#error = $state<unknown>(null);
	#mode = $state<'client' | 'server'>('client');
	#query_state = $state<Database.SearchQuery<T>>({});

	/** Reactive array of scored search hits ({ id, score, document }) */
	get hits(): SearchHit<T, Doc>[] {
		this.#subscriber();
		return this.#hits;
	}

	/** Convenience accessor for just the documents, in hit order */
	get items(): Doc[] {
		this.#subscriber();
		return this.#items;
	}

	/** Total matching count */
	get count(): number {
		this.#subscriber();
		return this.#count;
	}

	/** Whether the server has rows beyond the current window (see `loadMore`). */
	get has_more(): boolean {
		this.#subscriber();
		return this.#hits.length < this.#count;
	}

	/** Where the handle is in its lifecycle — see {@link HandleStatus}. */
	get status(): HandleStatus {
		this.#subscriber();
		return this.#status;
	}

	/** Any error from the query (set while `status === 'error'`) */
	get error(): unknown {
		return this.#error;
	}

	/**
	 * Whether a reactive listener currently holds the handle live. Read by the
	 * owning client so cache eviction never discards a subscribed handle.
	 */
	get live(): boolean {
		return this.#start_pending || this.#effect_cleanup !== null;
	}

	/** Which side answered the current results — updated with every result. */
	get mode(): 'client' | 'server' {
		this.#subscriber();
		return this.#mode;
	}

	/**
	 * The live, reactive query. Mutate fields directly (`posts.query.term = 'x'`)
	 * or bind to them (`<Input bind:value={posts.query.term} />`); the class
	 * re-queries automatically. Assigning a new object merges over defaults
	 * rather than overwriting them.
	 */
	get query(): Database.SearchQuery<T> {
		this.#subscriber();
		return this.#query_state;
	}

	set query(q: Partial<Database.SearchQuery<T>>) {
		this.#applyQuery(mergeQueryDefaults(this.#defaults, q));
	}

	constructor(entity_type: EntityType, deps: ListHandleDeps, query?: ListQueryInit<T>) {
		this.entity_type = entity_type;
		this.#deps = deps;
		this.#defaults = { ...DEFAULT_SEARCH_QUERY } as Database.SearchQuery<T>;

		let initial: Partial<Database.SearchQuery<T>> = {};
		if (typeof query === 'function') {
			this.#reactive_query = query;
			initial = untrack(() => query()) ?? {};
		} else if (query) {
			initial = query;
		}
		this.#applyQuery(mergeQueryDefaults(this.#defaults, initial));

		// createSubscriber drives the subscription lifecycle: the first reactive
		// read (from a template or effect) starts the effect root and worker
		// subscription; the cleanup runs automatically when the last listener
		// stops reading (e.g. the component unmounts).
		//
		// The start is deferred to a microtask so `$effect.root()` in `#start`
		// is created with NO active effect, i.e. parentless from birth. Svelte
		// runs this callback inside a render effect owned by whichever effect
		// FIRST read the handle — usually a transient template branch — and
		// parents the root to it. That root is then destroyed-but-orphaned
		// (`parent = null`) when the branch swaps, and if the orphaning lands
		// while a scheduling pass had already cleared the root's CLEAN flag,
		// nothing can reach it to restore the flag: every later
		// `Batch.schedule()` climb sees a non-CLEAN root and takes the
		// "already dirty, bail" early exit, so the root's effects never run
		// again. No error is thrown and `#stop` never fires (the new branch
		// re-reads the handle, so the subscriber count never hits zero) — the
		// handle just serves stale results forever. A parentless root is
		// immune: nothing can orphan it mid-schedule.
		this.#subscriber = createSubscriber(() => {
			if (this.#destroyed) return;
			// Pair the deferred start with its cleanup: `#stop` bumps the token,
			// so a subscribe-then-immediately-unsubscribe never wakes a dead
			// handle when the microtask finally runs.
			const token = ++this.#start_token;
			this.#start_pending = true;
			queueMicrotask(() => {
				if (this.#destroyed || token !== this.#start_token) return;
				this.#start_pending = false;
				this.#start();
			});
			return () => this.#stop();
		});
	}

	/**
	 * Manually refresh search results. Usually not needed — subscriptions
	 * auto-update. Useful for forced re-fetch or when subscription is down.
	 */
	async refresh(): Promise<void> {
		await this.#runQuery();
	}

	/**
	 * Run the current query once and resolve with the results — the one-shot
	 * form of the handle. Never starts a subscription, and works on SSR (the
	 * query is answered via the configured `fetch`). Rejects on failure.
	 */
	async load(): Promise<SearchResult<T, Doc>> {
		const result = await this.#runQuery(true);
		return {
			hits: result.hits as SearchHit<T, Doc>[],
			items: (result.hits as SearchHit<T, Doc>[]).map((h) => h.document),
			count: result.count,
			mode: result.mode,
		};
	}

	/**
	 * Grow the result window by `count` more rows (default 100). The live
	 * subscription keeps the whole window updated, so paging is a growing
	 * window rather than detached pages. `has_more` reports whether the server
	 * has rows beyond the current window.
	 */
	loadMore(count = 100): void {
		const current = untrack(() => this.#query_state.limit) ?? DEFAULT_SEARCH_QUERY.limit;
		this.#query_state.limit = current + count;
	}

	/**
	 * Wait for `DatabaseClient.init()` to settle before touching the worker.
	 * The worker proxy exists before its tables are registered, so a query
	 * that wins that race comes back `Unknown entity type` and the handle
	 * silently renders an empty list at boot. Resolves immediately when there
	 * is no init to wait for (SSR, or a fetch-only client) — that is what
	 * keeps `#listViaFetch` from deadlocking. A failed init resolves too: the
	 * query then runs and surfaces its own error rather than hanging.
	 */
	async #whenReady(): Promise<void> {
		const ready = this.#deps.whenReady?.();
		if (!ready) return;
		try {
			await ready;
		} catch {
			// init() failed — let the query proceed and report the real failure.
		}
	}

	/** Run the query once (worker or SSR fetch) and apply the result. */
	async #runQuery(rethrow = false): Promise<WorkerSearchResult> {
		// Sign-out freeze: run nothing, touch nothing — not even `status`.
		if (this.#deps.isFrozen?.()) {
			return { hits: [], count: 0, mode: untrack(() => this.#mode) };
		}
		await this.#whenReady();
		if (this.#destroyed || this.#deps.isFrozen?.()) {
			return { hits: [], count: 0, mode: untrack(() => this.#mode) };
		}
		const token = ++this.#push_token;
		try {
			if (this.#status !== 'loading') this.#status = 'refreshing';
			const query = untrack(() => $state.snapshot(this.#query_state) as SearchQueryInput);
			this.#sent_query = JSON.stringify(query);
			const worker = this.#deps.getWorker();
			let result: WorkerSearchResult;
			if (worker) {
				result = await worker.list(this.entity_type, query);
			} else {
				result = await this.#listViaFetch(query);
			}
			// A newer push already delivered — this result is stale for the live
			// state, but still the answer to THIS call. A sign-out freeze that
			// landed mid-flight drops the result the same way.
			if (
				!this.#destroyed &&
				!this.#deps.isFrozen?.() &&
				token >= this.#delivered_token
			) {
				this.#delivered_token = token;
				this.#hits = result.hits as SearchHit<T, Doc>[];
				this.#count = result.count;
				this.#mode = result.mode;
				this.#error = null;
				this.#status = 'ready';
				// This one-shot claimed a token the live subscription never saw. The
				// worker keeps echoing the older one, so every later push would fail
				// the sequence guard and the list would freeze until a reload. Hand
				// the subscription this token.
				if (worker && this.#subscriber_id && token === this.#push_token) {
					const subscriber_id = this.#subscriber_id;
					void worker
						.updateSubscription(subscriber_id, query, token)
						.then((known) => {
							if (!known) this.#resubscribe(worker, subscriber_id);
						})
						.catch(() => {});
				}
			}
			return result;
		} catch (e) {
			const wrapped = DelightError.fromWorker(e) ?? e;
			// Keep the last-known-good results; surface the failure only when no
			// newer result has landed in the meantime (and never once frozen).
			if (
				!this.#destroyed &&
				!this.#deps.isFrozen?.() &&
				token >= this.#delivered_token
			) {
				this.#error = wrapped;
				this.#status = 'error';
			}
			if (rethrow) throw wrapped;
			return { hits: [], count: 0, mode: this.#mode };
		}
	}

	/** SSR / pre-init query path via the auto-generated list endpoint. */
	async #listViaFetch(query: SearchQueryInput): Promise<WorkerSearchResult> {
		const fetcher = this.#deps.fetch ?? globalThis.fetch;
		const params = encodeSearchQuery({ sparse: true, ...query });
		const qs = params.toString();
		const response = await fetcher(`/api/${this.entity_type}${qs ? '?' : ''}${qs}`);
		if (!response.ok) {
			throw await errorFromResponse(response, `List ${this.entity_type} failed`);
		}
		const body = (await response.json()) as {
			hits?: { id: string; document: Record<string, unknown>; score: number }[];
			count?: number;
		};
		return { hits: body.hits ?? [], count: body.count ?? 0, mode: 'server' };
	}

	/**
	 * Force full cleanup. Not normally needed — the class auto-cleans when the
	 * last reactive listener stops reading. Call this only to force teardown
	 * while readers are still active (e.g. on scope change).
	 */
	destroy(): void {
		this.#destroyed = true;
		this.#stop();
	}

	/**
	 * Called by the owning client after `setScope()` or a second `init()`.
	 * The worker dropped this handle's subscription along with the previous
	 * scope, and the results on screen belong to that scope: clear them, and
	 * when the handle is live, subscribe again against the current scope.
	 * @internal
	 */
	rescope(): void {
		if (this.#destroyed) return;
		// Anything still in flight for the previous scope now reads as stale.
		this.#delivered_token = ++this.#push_token;
		this.#hits = [];
		this.#count = 0;
		this.#error = null;
		this.#status = 'loading';
		// A pending start subscribes after the new `init()` on its own.
		if (!this.#effect_cleanup) return;
		this.#teardown();
		this.#start();
	}

	/**
	 * Called by the owning client before it leaves `worker` for another
	 * database's worker: drop this handle's subscription there, waiting for one
	 * still being set up. {@link rescope} subscribes again on the new worker.
	 * @internal
	 */
	async detachWorker(worker: Remote<DatabaseWorker>): Promise<void> {
		const subscribing = this.#subscribing;
		if (subscribing) {
			// Its own continuation runs first: it records the id, or unsubscribes
			// it when its cycle has ended.
			await subscribing.catch(() => {});
			if (this.#subscribing === subscribing) this.#subscribing = null;
		}
		const id = this.#subscriber_id;
		if (!id || this.#subscriber_worker !== worker) return;
		this.#subscriber_id = null;
		this.#subscriber_worker = null;
		await worker.unsubscribe(id).catch(() => {});
	}

	// -- private --

	/** Start the subscription and reactive effects. Called by createSubscriber. */
	#start(): void {
		if (this.#effect_cleanup) return;
		this.#deps.onLive?.(true);

		this.#effect_cleanup = $effect.root(() => {
			// If a reactive query function was passed, keep #query_state in sync.
			if (this.#reactive_query) {
				$effect(() => {
					const q = this.#reactive_query!();
					untrack(() => {
						this.#applyQuery(mergeQueryDefaults(this.#defaults, q));
					});
				});
			}

			// Watch #query_state and push changes to the worker subscription.
			// Compared against the last SENT query rather than skipping the first
			// run: the first flush may already carry a change (a reactive query
			// function that settled between construction and this flush), and a
			// first-run skip would swallow it permanently.
			$effect(() => {
				const snapshot = JSON.stringify($state.snapshot(this.#query_state));
				if (snapshot === untrack(() => this.#sent_query)) return;
				this.#schedulePushQuery();
			});
		});

		this.#initSubscription();
	}

	/**
	 * Tear down subscription and effects. Called by createSubscriber cleanup.
	 * Safe to call when `#start` never ran (a deferred start that was cancelled
	 * before its microtask fired): everything below is null-guarded, and the
	 * token bump is what cancels that pending start.
	 */
	#stop(): void {
		this.#teardown();
		this.#deps.onLive?.(false);
		this.#deps.release();
	}

	/**
	 * Everything {@link #stop} does except giving up the cache entry. The token
	 * bump makes any subscribe still in flight for this cycle unsubscribe what
	 * it gets back.
	 */
	#teardown(): void {
		this.#start_token++;
		this.#start_pending = false;
		if (this.#push_timer !== null) {
			clearTimeout(this.#push_timer);
			this.#push_timer = null;
		}
		if (this.#effect_cleanup) {
			this.#effect_cleanup();
			this.#effect_cleanup = null;
		}
		if (this.#subscriber_id) {
			void this.#subscriber_worker?.unsubscribe(this.#subscriber_id).catch(() => {});
			this.#subscriber_id = null;
			this.#subscriber_worker = null;
		}
		this.#init_promise = null;
		this.#sent_query = null;
	}

	/** Replace #query_state contents in place so reactive bindings stay stable. */
	#applyQuery(q: Database.SearchQuery<T>): void {
		const state = this.#query_state as Record<string, unknown>;
		for (const k of Object.keys(state)) {
			if (!(k in q)) delete state[k];
		}
		for (const [k, v] of Object.entries(q)) {
			if (!deepEqual(state[k], v)) state[k] = v;
		}
	}

	/**
	 * Leading-edge debounce around #pushQuery: the first change after a quiet
	 * period pushes immediately (no added latency for a lone change), while
	 * rapid follow-ups (e.g. typing) coalesce into one trailing push. The
	 * trailing push snapshots #query_state at fire time, so it always sends
	 * the latest query.
	 */
	#schedulePushQuery(): void {
		const now = Date.now();
		const debounce = this.#deps.debounce ?? QUERY_DEBOUNCE_MS;
		if (debounce <= 0) {
			if (this.#push_timer !== null) clearTimeout(this.#push_timer);
			this.#push_timer = null;
			this.#last_push_at = now;
			void this.#pushQuery();
			return;
		}
		if (this.#push_timer === null && now - this.#last_push_at >= debounce) {
			this.#last_push_at = now;
			void this.#pushQuery();
			return;
		}
		if (this.#push_timer !== null) clearTimeout(this.#push_timer);
		this.#push_timer = setTimeout(() => {
			this.#push_timer = null;
			this.#last_push_at = Date.now();
			void this.#pushQuery();
		}, debounce);
	}

	async #pushQuery(): Promise<void> {
		if (this.#destroyed || this.#deps.isFrozen?.()) return;
		await this.#whenReady();
		if (this.#destroyed || this.#deps.isFrozen?.()) return;
		const worker = this.#deps.getWorker();
		if (this.#subscriber_id && worker && worker === this.#subscriber_worker) {
			const token = ++this.#push_token;
			if (this.#status !== 'loading') this.#status = 'refreshing';
			try {
				// The subscription callback delivers the result (and the 'ready' /
				// 'error' status) before this await resolves.
				const query = $state.snapshot(this.#query_state) as SearchQueryInput;
				this.#sent_query = JSON.stringify(query);
				const subscriber_id = this.#subscriber_id;
				const known = await worker.updateSubscription(subscriber_id, query, token);
				if (!known) this.#resubscribe(worker, subscriber_id);
			} catch {
				await this.refresh();
			}
		} else {
			await this.refresh();
		}
	}

	/**
	 * The worker no longer knows `subscriber_id` (its dead-tab sweep dropped
	 * it): subscribe again, unless the handle has moved on to another
	 * subscription or worker meanwhile.
	 */
	#resubscribe(worker: Remote<DatabaseWorker>, subscriber_id: string): void {
		if (this.#subscriber_id !== subscriber_id || this.#subscriber_worker !== worker)
			return;
		this.#subscriber_id = null;
		this.#subscriber_worker = null;
		this.#init_promise = null;
		if (!this.#effect_cleanup) return;
		void this.#initSubscription();
	}

	async #initSubscription(): Promise<void> {
		if (this.#destroyed || this.#deps.isFrozen?.()) return;
		if (this.#init_promise) return;
		// The start cycle this subscription belongs to. `#stop` bumps the token,
		// so anything that resolves after a stop (or a stop-then-restart) can
		// tell it no longer owns the handle.
		const cycle = this.#start_token;
		const current = () => !this.#destroyed && cycle === this.#start_token;

		// Record the query we are about to subscribe with SYNCHRONOUSLY, before
		// any await: the query watcher's first flush lands in a microtask, and
		// it compares against `#sent_query` to decide whether the reactive query
		// moved. Leaving it `null` across the awaits below would make that flush
		// fire a redundant one-shot query on every start.
		this.#sent_query = JSON.stringify(untrack(() => $state.snapshot(this.#query_state)));

		this.#init_promise = (async () => {
			// Never subscribe against a worker whose tables are not registered
			// yet — `subscribe` would reject with `Unknown entity type` and the
			// handle would sit in 'error' with an empty list forever.
			await this.#whenReady();
			if (!current() || this.#deps.isFrozen?.()) return;

			const worker = this.#deps.getWorker();
			if (!worker) {
				// SSR / no client init: no live subscription exists — answer the
				// current query once so reactive readers still get data. Clear the
				// guard so a later start can still subscribe for real.
				this.#init_promise = null;
				void this.#runQuery();
				return;
			}

			try {
				// Re-snapshot + re-record right before `subscribe`: the query may
				// have moved while init was still settling, and `#sent_query` must
				// name the query this subscription actually serves.
				const initial_query = untrack(
					() => $state.snapshot(this.#query_state) as SearchQueryInput,
				);
				this.#sent_query = JSON.stringify(initial_query);
				const subscribe_token = this.#push_token;
				const subscribing = worker.subscribe(
					this.entity_type,
					initial_query,
					(result: WorkerSearchResult) => {
						// Destroyed, frozen (sign-out), or a subscription from a cycle
						// that has since stopped: a late-arriving push must not touch
						// the displayed results.
						if (!current() || this.#deps.isFrozen?.()) return;
						// Sequence guard: the worker echoes the token of the query each
						// result answered. A slow push that arrives after a newer one has
						// delivered is stale — drop it rather than regress the list.
						const token = result.token ?? this.#delivered_token;
						if (token < this.#delivered_token) return;
						this.#delivered_token = token;
						if (result.error) {
							// Keep the last-known-good results on screen; surface the
							// failure through the error state instead of blanking the list.
							this.#error = new DelightError(result.error);
							this.#status = 'error';
							return;
						}
						this.#hits = result.hits as SearchHit<T, Doc>[];
						this.#count = result.count;
						this.#mode = result.mode;
						this.#error = null;
						this.#status = 'ready';
					},
					subscribe_token,
					// Liveness probe, for a worker without Web Locks (see
					// `DatabaseWorker.subscribe`).
					async () => true,
					this.#deps.clientId?.(),
				);
				this.#subscribing = subscribing;
				const subscriber_id = await subscribing;
				// Stopped (or stopped and restarted) while `subscribe` was in
				// flight: `#stop` had no id to unsubscribe, so this cycle must,
				// or the worker keeps running the query for nobody.
				if (!current()) {
					void worker.unsubscribe(subscriber_id).catch(() => {});
					return;
				}
				this.#subscriber_id = subscriber_id;
				this.#subscriber_worker = worker;
				// The query may have moved while subscribe was in flight (or in the
				// flush that started this subscription) — bring the subscription up
				// to date, or it serves the stale query on every future notification.
				const now_query = JSON.stringify(
					untrack(() => $state.snapshot(this.#query_state)),
				);
				// A one-shot (`refresh()`, or a query change pushed before there was
				// a subscription to update) may also have claimed a newer token while
				// subscribe was in flight; catch the subscription up to it.
				if (now_query !== this.#sent_query || this.#push_token !== subscribe_token) {
					this.#schedulePushQuery();
				}
			} catch (e) {
				if (!current()) return;
				this.#error = DelightError.fromWorker(e) ?? e;
				this.#status = 'error';
				this.#init_promise = null;
			}
		})();

		await this.#init_promise;
	}
}

// ---------------------------------------------------------------------------
// Worker call tracking (for leaving a worker)
// ---------------------------------------------------------------------------

const SETTLE_CALLS = Symbol('settle_calls');
const ABANDON_CALLS = Symbol('abandon_calls');

/** How long each step of leaving a worker may wait on it before moving on. */
const LEAVE_WAIT_MS = 2000;

/** A worker remote that knows which of the client's calls on it are still in flight. */
type TrackedWorker = Remote<DatabaseWorker> & {
	/** Resolves once every call in flight on this worker has settled. */
	[SETTLE_CALLS](): Promise<void>;
	/** Rejects every call still in flight (and any later one) with `scope_changed`. */
	[ABANDON_CALLS](): void;
};

/** Waits for `promise` to settle, or `ms`, whichever comes first. Never rejects. */
async function within(promise: Promise<unknown>, ms: number): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		promise.then(
			() => {},
			() => {},
		),
		new Promise<void>((resolve) => {
			timer = setTimeout(resolve, ms);
		}),
	]);
	clearTimeout(timer);
}

/**
 * Wrap a worker remote so every call made through it is tracked. Before a
 * client leaves a worker it lets its calls in flight finish, then rejects the
 * rest as `scope_changed`. Closing the port rejects them too, but only once
 * the last client in the tab lets go, and as a closed connection rather than
 * as the scope change the caller can act on.
 */
function trackWorkerCalls(remote: Remote<DatabaseWorker>): TrackedWorker {
	const pending = new Set<Promise<unknown>>();
	let abandon: (error: unknown) => void = () => {};
	const abandoned = new Promise<never>((_, reject) => {
		abandon = reject;
	});
	abandoned.catch(() => {});
	const settle = async () => {
		await Promise.allSettled(pending);
	};
	return new Proxy(remote, {
		get(target, property) {
			if (property === SETTLE_CALLS) return settle;
			if (property === ABANDON_CALLS) {
				return () =>
					abandon(
						new DelightError({
							message: 'The database scope changed while the operation was in flight',
							status: 409,
							code: 'scope_changed',
						}),
					);
			}
			const value: unknown = Reflect.get(target, property);
			if (typeof value !== 'function') return value;
			return new Proxy(value, {
				apply(fn, this_arg, args) {
					const call = Promise.race([Reflect.apply(fn, this_arg, args), abandoned]);
					pending.add(call);
					const done = () => void pending.delete(call);
					call.then(done, done);
					return call;
				},
			});
		},
	}) as TrackedWorker;
}

// ---------------------------------------------------------------------------
// DatabaseClient — main entry point
// ---------------------------------------------------------------------------

export class DatabaseClient<T extends TableMap = TableMap> {
	#config: DatabaseClientConfig<T>;
	#worker: Remote<DatabaseWorker> | null = null;
	#status = $state<DatabaseStatus>('idle');
	/**
	 * The in-flight (or settled) `init()`. Handles await it before issuing a
	 * query, so nothing reaches the worker before its tables are registered.
	 * `null` means there is nothing to wait for — SSR, a fetch-only client, or
	 * after `destroy()` — and handles fall through to their fetch path.
	 */
	#ready_promise: Promise<void> | null = null;
	#destroyed = false;
	/**
	 * Sign-out freeze (deliberately NOT reactive — flipping it must never
	 * itself cause a repaint). While set, `#invalidateEntity` is a no-op,
	 * refresh proxies do nothing, and every handle drops late-arriving
	 * results — displayed values stay exactly as they are until the app
	 * navigates away. Cleared by the next `init()` (fresh sign-in).
	 */
	#frozen = false;
	#external_unsubscribe: (() => void) | void = undefined;
	#external_unreconnect: (() => void) | void = undefined;
	/** Why the last `init()` failed (`status === 'error'`). */
	#error = $state.raw<unknown>(null);
	/**
	 * The worker connection this client holds (see `acquireWorker`), by
	 * `db_name`. There is one worker per `db_name`, so a different `db_name`
	 * means leaving this worker for another. `worker` is `null` while the
	 * acquire is in flight. Only code running on {@link #worker_switch} changes
	 * it. `#worker` is the worker calls go to, and is set only for the current
	 * init.
	 */
	#held: { name: string; worker: TrackedWorker | null } | null = null;
	/**
	 * Serializes every acquire, leave and release (init, setScope, destroy), so
	 * a hold is never taken twice or released twice.
	 */
	#worker_switch: Promise<unknown> = Promise.resolve();
	/**
	 * Bumped by every `init()` and by `destroy()`. An init whose epoch is no
	 * longer current has been superseded: it attaches nothing and changes
	 * nothing.
	 */
	#init_epoch = 0;
	/**
	 * The last `init()`'s work on the held worker (its `init` and listener
	 * registrations). Leaving the worker waits for it, so whatever it
	 * registered is there to unhook before the port closes.
	 */
	#worker_attach: Promise<unknown> | null = null;

	/**
	 * `base` (by default `config.fetch`, else the global `fetch`) with
	 * `config.headers` added. A header the request sets itself wins. The
	 * headers are read per call, so headers passed to `setScope()` apply at
	 * once.
	 */
	#withHeaders(base?: typeof globalThis.fetch): typeof globalThis.fetch {
		return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			const fetcher = base ?? this.#config.fetch ?? globalThis.fetch;
			const extra = Object.entries(this.#config.headers ?? {});
			if (extra.length === 0) {
				return init === undefined ? fetcher(input) : fetcher(input, init);
			}
			const headers = new Headers(init?.headers);
			for (const [name, value] of extra) {
				if (!headers.has(name)) headers.set(name, value);
			}
			return fetcher(input, { ...init, headers });
		};
	}

	/** {@link #withHeaders} over `config.fetch`. */
	#fetchWithHeaders = this.#withHeaders();
	/** This client's listener registrations in the worker, for re-init and destroy. */
	#outbox_listener_id: string | null = null;
	#entity_listener_id: string | null = null;
	/**
	 * The Web Lock this client holds while it lives (see `#holdClientLock`).
	 * Its name is the client id the worker's dead-tab sweep checks; leaving a
	 * worker trades it for one under a new name (see `#leaveWorker`).
	 */
	#client_lock: { name: string; release: () => void } | null = null;
	/** Removes the `online` / `visibilitychange` sync triggers. */
	#sync_triggers: (() => void) | null = null;
	/** When the last background sync started (epoch ms). */
	#last_sync_at = 0;
	/** The one retry of a boot sync that did not catch up (see `#backgroundSync`). */
	#sync_retry_timer: ReturnType<typeof setTimeout> | null = null;

	/**
	 * Per-entity reactive version cells, keyed `type:id`. `db.get` reads its
	 * key's cell synchronously before awaiting, which registers a reactive
	 * dependency when called from inside `$derived`/`$effect`; a mutation bumps
	 * that one cell, so only that key's readers re-run.
	 *
	 * A plain `Map`, not a `SvelteMap`: reading a key a `SvelteMap` lacks
	 * subscribes to the whole map, and adding any key re-ran every such
	 * reader. A cell exists only while something reads its key, so
	 * invalidating any other key changes nothing, and the map never outgrows
	 * what is on screen.
	 */
	#entity_versions = new Map<string, VersionCell>();

	/**
	 * LRU cap shared by `#entity_cache`, `#get_cache` and `#list_cache`. Each
	 * entry retains full entity copies; eviction skips entries that hold live
	 * state (an active subscriber or unsaved changes), so exceeding the cap is
	 * possible but self-limiting.
	 */
	static readonly #HANDLE_CACHE_LIMIT = 200;

	/**
	 * Cached `EntityState` instances keyed by `type:id`. Scoped to the
	 * DatabaseClient so per-request SvelteKit SSR (where the layout creates
	 * a fresh client) is cache-isolated, while client sessions still reuse
	 * the same wrapper across navigations / multiple reads of the same id.
	 * Bounded (LRU) — instances used once (e.g. a `load()` in `+page.ts`)
	 * would otherwise accumulate for the lifetime of the session. An evicted
	 * instance keeps working standalone; the same key just constructs fresh.
	 */
	#entity_cache = new Map<string, EntityState>();

	/**
	 * Cached `EntityHandle` instances keyed by `type:id` — `db.get` in a load
	 * function and in a component must land on the same handle, so the
	 * component reads the value the load already fetched. Entries drop themselves when
	 * their last reactive listener stops reading; handles that never start a
	 * subscription (awaited `.load()` only) are bounded by LRU eviction
	 * instead. An evicted handle keeps working standalone.
	 */
	#get_cache = new Map<string, EntityHandle>();

	/**
	 * Cached `ListHandle` instances keyed by `type?source&<canonical query>`
	 * (static object queries only — function-form queries are per-call).
	 * Entries drop themselves when their last reactive listener stops reading;
	 * handles that never subscribe (awaited `.load()` only) are bounded by LRU
	 * eviction instead.
	 */
	#list_cache = new Map<string, ListHandle>();

	/**
	 * Every list and get handle a reactive listener currently holds, cached or
	 * not (function-form list queries never are). A scope change restarts
	 * these; the caches alone cannot find them all.
	 */
	#live_lists = new Set<ListHandle>();
	#live_gets = new Set<EntityHandle>();
	/** Whether an `init()` has completed, so the next one is a re-init. */
	#initialized = false;
	/**
	 * The `db_name` the cached handles were read under. `null` after
	 * `signOut()`: whoever signs in next must not see the previous rows.
	 */
	#handles_db_name: string | null = null;

	/**
	 * The outbox mirror. Populated only when `offline: true` — otherwise it
	 * reports an empty, always-`synced` queue, which is the truth for a client
	 * that has none.
	 */
	#outbox = $state<OutboxSnapshot>({
		pending_count: 0,
		failed: [],
		sync_state: 'synced',
	});

	/** How many mutations are queued and not yet accepted by the server. */
	get pending_count(): number {
		return this.#outbox.pending_count;
	}

	/**
	 * Mutations the server rejected with a 4xx, plus the ones skipped because an
	 * earlier change to the same row was rejected. Nothing retries these — call
	 * {@link retryFailed} or {@link discardFailed}.
	 */
	get failed(): FailedOperation[] {
		return this.#outbox.failed;
	}

	/**
	 * `synced` | `syncing` | `offline` | `error` — the whole sync UI, in one
	 * value. `error` means something is in {@link failed}.
	 */
	get sync_state(): SyncState {
		return this.#outbox.sync_state;
	}

	/** Whether the initial sync is in progress */
	#syncing = $state(false);

	/** Whether the initial sync has completed */
	#synced = $state(false);

	/**
	 * Whether the app has finished its initial hydration. Drives the read
	 * path in `EntityState.load()`: pre-hydration uses a main-thread fetch
	 * (so SSR + client share the SvelteKit fetch cache and the first paint
	 * serves the latest data); post-hydration uses the worker's IDB cache
	 * for instant client-side navigation.
	 *
	 * `init()` schedules a short timer to flip this automatically after the
	 * browser has finished the initial hydration task — the timer fires
	 * after the first `+page.ts` load has read the flag but well before the
	 * user can interact with the page.
	 */
	#hydrated = $state(false);
	#hydrate_timer: ReturnType<typeof setTimeout> | null = null;

	get syncing(): boolean {
		return this.#syncing;
	}

	get synced(): boolean {
		return this.#synced;
	}

	/** Where the client is in its lifecycle — see {@link DatabaseStatus}. */
	get status(): DatabaseStatus {
		return this.#status;
	}

	/** Why the last `init()` failed, while `status === 'error'`; otherwise `null`. */
	get error(): unknown {
		return this.#error;
	}

	constructor(config: DatabaseClientConfig<T>) {
		this.#config = { ...config };
	}

	/**
	 * Initialize the client — loads IDB cache, syncs with server, builds indices.
	 *
	 * The returned promise is also stashed as `#ready_promise` (synchronously,
	 * before any await) so handles can wait for it. `#worker` is assigned as
	 * soon as the worker module loads, which is well before `worker.init()`
	 * registers the tables — a query issued in that window comes back
	 * `Unknown entity type` and leaves the handle empty and in 'error'. Only
	 * the promise tells the two apart.
	 */
	init(): Promise<void> {
		if (typeof window === 'undefined') return Promise.resolve(); // SSR guard
		const epoch = ++this.#init_epoch;
		const promise = this.#init(epoch);
		this.#ready_promise = promise;
		return promise;
	}

	async #init(epoch: number): Promise<void> {
		this.#destroyed = false;
		// A fresh init un-freezes: after signOut(), a new sign-in calls init()
		// and the client must come back to life normally.
		this.#frozen = false;
		this.#status = 'initializing';
		this.#error = null;
		// Before anything registers on the worker: the sweep checks this lock.
		this.#holdClientLock();
		try {
			if (await this.#initWorker(epoch)) return;
			// Superseded by a later init() (or destroy()). Resolve with the
			// client as that one leaves it, never half switched.
			const ready = this.#ready_promise;
			if (ready) await ready;
		} catch (error) {
			const wrapped = DelightError.fromWorker(error) ?? error;
			// A later init() or a destroy() owns the status now.
			if (epoch === this.#init_epoch && !this.#destroyed) {
				this.#error = wrapped;
				this.#status = 'error';
			}
			throw wrapped;
		}
	}

	/** Returns whether this init completed; `false` when it was superseded. */
	async #initWorker(epoch: number): Promise<boolean> {
		// Snapshot what this init is for: a later setScope() changes the config
		// while this one is still in flight.
		const db_name = this.#config.db_name;
		const headers = { ...this.#config.headers };
		const worker = await this.#holdWorker(db_name, epoch);
		if (!worker || epoch !== this.#init_epoch) return false;
		const attach = this.#attachWorker(worker, db_name, headers);
		this.#worker_attach = attach.catch(() => {});
		await attach;
		if (epoch !== this.#init_epoch) return false;
		this.#activate();
		return true;
	}

	/**
	 * Hold the worker for `db_name`, on the switch queue. One hold per client,
	 * however many times init() runs (setScope, re-sign-in): destroy()
	 * releases exactly what was acquired. There is one worker per `db_name`,
	 * so a new `db_name` first leaves the current worker (other tabs on it
	 * keep it) and then acquires the new one. A worker is never re-pointed at
	 * another database.
	 *
	 * Resolves `null` when the init was superseded. Whatever it acquired stays
	 * in `#held`, for the next init to reuse or leave, or for destroy() to
	 * release.
	 */
	#holdWorker(db_name: string, epoch: number): Promise<TrackedWorker | null> {
		const run = this.#worker_switch.then(async () => {
			if (epoch !== this.#init_epoch) return null;
			if (this.#held && this.#held.name !== db_name) await this.#leaveWorker();
			if (epoch !== this.#init_epoch) return null;
			if (!this.#held) {
				const held: { name: string; worker: TrackedWorker | null } = {
					name: db_name,
					worker: null,
				};
				this.#held = held;
				try {
					held.worker = trackWorkerCalls(await acquireWorker(db_name, this.#config.dev));
				} catch (error) {
					// The failed connection is dropped from the cache; nothing to release.
					this.#held = null;
					throw error;
				}
			}
			if (epoch !== this.#init_epoch) return null;
			this.#worker = this.#held.worker;
			return this.#held.worker;
		});
		this.#worker_switch = run.catch(() => {});
		return run;
	}

	/**
	 * Leave the held worker, on the switch queue: unhook everything this
	 * client registered on it (outbox and entity-change listeners, live list
	 * subscriptions), let calls still in flight on it settle, then release
	 * it. Under a SharedWorker the port stays open while another client in
	 * the tab holds it, and anything left registered would keep being called
	 * until the worker's dead-tab sweep finds this client's old lock gone.
	 *
	 * Every wait is bounded: a call on a port that never answers must not
	 * hang the switch queue, and everything behind it.
	 */
	async #leaveWorker(): Promise<void> {
		const held = this.#held;
		if (!held) return;
		// Before any await: a handle that stops meanwhile leaves the set.
		const lists = [...this.#live_lists];
		const tracked = held.worker;
		if (tracked && this.#worker === tracked) this.#worker = null;
		if (tracked) {
			const worker = tracked;
			await within(this.#worker_attach ?? Promise.resolve(), LEAVE_WAIT_MS);
			await within(
				Promise.all([
					this.#unsubscribeWorkerListeners(worker),
					...lists.map((handle) => handle.detachWorker(worker)),
				]),
				LEAVE_WAIT_MS,
			);
			// The port closes on release when this is the last holder in the
			// tab. A call still in flight there would never settle: give it a
			// moment to finish, then reject it.
			const last_holder = workerHolders(held.name) <= 1;
			if (last_holder) await within(worker[SETTLE_CALLS](), LEAVE_WAIT_MS);
			// Same rule as destroy(): only the last holder of a dedicated Worker
			// tears its state down; a SharedWorker's belongs to its other tabs.
			if (last_holder && !isWorkerShared(held.name)) {
				await within(
					worker.destroy().catch(() => {}),
					LEAVE_WAIT_MS,
				);
			}
			if (last_holder) worker[ABANDON_CALLS]();
		}
		this.#held = null;
		this.#worker_attach = null;
		releaseWorker(held.name);
		// A subscribe the waits above gave up on is still registered on the old
		// worker, under an id this client never learned. It names this lock, so
		// trade the lock for one under a new name: the next worker gets the new
		// name, and the old worker's sweep finds the old one free and drops what
		// is left. (destroy() has already taken the lock and releases it itself.)
		const lock = this.#client_lock;
		if (lock) {
			this.#client_lock = null;
			this.#holdClientLock();
			lock.release();
		}
	}

	/**
	 * Initialize `worker` for `db_name` and register this client's listeners
	 * on it. `headers` are the ones the init was started with.
	 */
	async #attachWorker(
		worker: Remote<DatabaseWorker>,
		db_name: string,
		headers: Record<string, string>,
	): Promise<void> {
		// Extract serializable config from table definitions
		const tables: Record<
			string,
			{
				index_schema: Record<string, unknown>;
				carried_fields: string[];
				derived_fields: string[];
				server_indexed_fields: string[];
				search_options?: Record<string, { weight?: number; max_tokens?: number }>;
				primary_key: string;
				primary_key_type?: 'string' | 'number';
			}
		> = {};
		for (const [name, table] of Object.entries(this.#config.tables)) {
			tables[name] = {
				index_schema: table.config.index_schema as Record<string, unknown>,
				// Carried fields are absent from `index_schema` by design, but they
				// still belong in the local optimistic projection — without them a
				// locally-created entity would lose them until the server echo.
				carried_fields: table.config.carried_fields ?? [],
				// Their values live only in the server's sparse projection, so the
				// worker keeps the indexed ones when it reindexes a full entity.
				derived_fields: Object.entries(table._)
					.filter(
						([, field]) => (field as { _?: { derived?: unknown } })._?.derived === true,
					)
					.map(([name]) => name),
				server_indexed_fields: table.config.server_indexed_fields ?? [],
				search_options: table.config.search_options,
				primary_key: table.config.primary_key,
				primary_key_type: table.config.primary_key_type,
			};
		}

		const entities: Record<
			string,
			{
				search_mode?: 'client' | 'server';
				cache?: boolean;
				max_synced_docs?: number | false;
			}
		> = {};
		if (this.#config.entities) {
			for (const [name, overrides] of Object.entries(this.#config.entities)) {
				if (overrides) {
					entities[name] = overrides;
				}
			}
		}

		await worker.init({
			tables,
			entities,
			db_name,
			max_synced_docs: this.#config.max_synced_docs,
			offline: this.#config.offline,
			headers,
		});

		// A re-init (setScope, a second init()) replaces this client's
		// listeners rather than stacking a second set beside the first.
		void this.#unsubscribeWorkerListeners(worker);

		if (this.#config.offline) {
			const { id, snapshot } = await worker.subscribeOutbox(
				(next: OutboxSnapshot) => {
					if (this.#frozen || this.#destroyed) return;
					this.#outbox = next;
				},
				(operation: FailedOperation) => {
					if (this.#frozen || this.#destroyed) return;
					this.#config.onMutationFailed?.(operation);
				},
				// Liveness probe for the worker's dead-tab sweep, and the lock it
				// checks first.
				async () => true,
				this.#client_lock?.name,
			);
			// The client left this worker while the call was in flight (a leave
			// that stopped waiting for this attach): undo it rather than leave a
			// listener behind there.
			if (this.#held?.worker !== worker) {
				void worker.unsubscribeOutbox(id).catch(() => {});
				return;
			}
			this.#outbox_listener_id = id;
			if (snapshot) this.#outbox = snapshot;
			this.#attachForegroundDrain();
		}

		// Server changes the worker learns about on its own (a sync page, a
		// rolled-back offline write) drop the cached row there; bump the
		// versions here so `db.get` readers of those rows refetch. Only rows
		// something on this page has asked for are bumped — a backfill page can
		// name thousands of ids nobody is reading.
		const entity_listener_id = await worker.subscribeEntityChanges(
			(changes: EntityChangeBatch[]) => {
				if (this.#frozen || this.#destroyed) return;
				for (const { entity_type, ids } of changes) {
					for (const id of ids) {
						const key = `${entity_type}:${id}`;
						if (
							this.#get_cache.has(key) ||
							this.#entity_cache.has(key) ||
							this.#entity_versions.has(key)
						) {
							this.#invalidateEntity(entity_type, id);
						}
					}
				}
			},
			async () => true,
			this.#client_lock?.name,
		);
		// See the outbox listener above.
		if (this.#held?.worker !== worker) {
			void worker.unsubscribeEntityChanges(entity_listener_id).catch(() => {});
			return;
		}
		this.#entity_listener_id = entity_listener_id;
	}

	/** The rest of `init()`, once the worker is ready: handles, sync, hooks. */
	#activate(): void {
		// signOut() froze the client while this init was in flight (it waited
		// for the init, then wiped): it stays signed out.
		if (this.#frozen || this.#destroyed) return;
		if (this.#initialized) {
			// A re-init (setScope, re-sign-in): the worker dropped the list
			// subscriptions of a previous scope, and handles still on screen show
			// its rows.
			this.#rescopeHandles(this.#handles_db_name !== this.#config.db_name);
		} else {
			// Clear stale caches so new instances get the active worker
			this.#entity_cache.clear();
			this.#get_cache.clear();
			this.#list_cache.clear();
		}
		this.#initialized = true;
		this.#handles_db_name = this.#config.db_name;

		this.#status = 'ready';

		// Flip the hydration flag on the next macrotask. This runs after the
		// current SvelteKit boot task drains — in particular after the
		// initial `+page.ts` load has synchronously started and read the
		// flag — but long before the user can interact with the page. 50ms
		// is a generous buffer; macrotasks from here queue behind anything
		// the browser is already chewing through for paint.
		if (this.#hydrate_timer) clearTimeout(this.#hydrate_timer);
		this.#hydrate_timer = setTimeout(() => {
			this.#hydrate_timer = null;
			if (!this.#destroyed) this.#hydrated = true;
		}, 50);

		// Fire sync in background — main thread tracks state
		this.#cancelSyncRetry();
		this.#backgroundSync(true);
		this.#attachSyncTriggers();

		// A second init() (setScope, re-sign-in) must not leave the previous
		// registration in place — every websocket event would be applied twice.
		this.#detachHooks();

		// A live channel that drops and comes back has missed every change made
		// while it was down — the change feed only carries what happens while it
		// is connected. Catch up with a sync (it pulls from the stored cursor, so
		// it only transfers the gap).
		if (this.#config.hooks?.onReconnect) {
			this.#external_unreconnect = this.#config.hooks.onReconnect(() => {
				if (!this.#worker || this.#frozen || this.#destroyed) return;
				this.#backgroundSync();
			});
		}

		// Wire up external subscription hook (e.g. websocket)
		if (this.#config.hooks?.onSubscribe) {
			this.#external_unsubscribe = this.#config.hooks.onSubscribe((event) => {
				if (!this.#worker || this.#frozen) return;
				// Apply the single change in place — search index + IDB + subscribers
				// update for just this entity. A full `sync([entity_type])` is
				// wasteful when we already know what changed; reconnect/page
				// refresh still triggers full sync via init().
				this.#worker
					.applyExternalChange(
						event.entity_type,
						event.type,
						event.id,
						event.data,
						event.sparse,
					)
					.then((applied) => {
						// A sign-out freeze mid-flight: nothing may repaint.
						if (this.#frozen) return;
						// Wakes `db.get` readers, which refetch (an event without
						// `data` dropped the worker's cached row, so that refetch
						// reaches the server).
						this.#invalidateEntity(event.entity_type, event.id);
						// `db.entity()` wrappers own their own reactive state — push
						// the fresh row into any cached instance so detail pages
						// live-update too. An event without `data` has no row to
						// push; the instance keeps its value until its next load().
						const key = `${event.entity_type}:${event.id}`;
						const cached = this.#entity_cache.get(key);
						if (!cached) return;
						if (event.type === 'delete') {
							cached.applyExternalDelete();
							this.#entity_cache.delete(key);
						} else if (applied) {
							cached.applyExternalUpdate(applied);
						}
					})
					.catch(() => {});
			});
		}
	}

	/**
	 * After a re-init: drop every cached handle nothing reads, and restart the
	 * live list handles, whose worker subscriptions a scope switch dropped.
	 * When the scope changed, live `db.get` handles and cached `db.entity()`
	 * instances are cleared too and read the new scope's row (a re-init of the
	 * same scope leaves them, and any unsaved edit, alone).
	 */
	#rescopeHandles(scope_changed: boolean): void {
		for (const [key, handle] of this.#list_cache) {
			if (!handle.live) this.#list_cache.delete(key);
		}
		for (const [key, handle] of this.#get_cache) {
			if (!handle.live) this.#get_cache.delete(key);
		}
		// Rescoping a handle never adds or removes one: a list handle restarts
		// without stopping, so it stays in the set it is iterated from.
		for (const handle of this.#live_lists) handle.rescope();
		if (!scope_changed) return;
		for (const handle of this.#live_gets) handle.rescope();
		for (const state of this.#entity_cache.values()) state.rescope();
	}

	/** Remove the websocket hook registrations made by the last `init()`. */
	#detachHooks(): void {
		this.#external_unsubscribe?.();
		this.#external_unsubscribe = undefined;
		this.#external_unreconnect?.();
		this.#external_unreconnect = undefined;
	}

	/** Drop this client's outbox and entity-change listeners from the worker. */
	async #unsubscribeWorkerListeners(worker: Remote<DatabaseWorker>): Promise<void> {
		const pending: Promise<void>[] = [];
		if (this.#outbox_listener_id) {
			pending.push(worker.unsubscribeOutbox(this.#outbox_listener_id).catch(() => {}));
			this.#outbox_listener_id = null;
		}
		if (this.#entity_listener_id) {
			pending.push(
				worker.unsubscribeEntityChanges(this.#entity_listener_id).catch(() => {}),
			);
			this.#entity_listener_id = null;
		}
		await Promise.all(pending);
	}

	/** At most one trigger-driven sync per this window. */
	static readonly #TRIGGER_SYNC_INTERVAL_MS = 30_000;

	/** How long after a boot sync that did not catch up its one retry runs. */
	static readonly #BOOT_SYNC_RETRY_MS = 5_000;

	/**
	 * Without a live change feed nothing tells the worker about server changes
	 * after the boot sync — a tab left open all day would serve a morning
	 * index. Catch up when the network returns and when the app comes back to
	 * the foreground, unless a feed is live (it already delivered the changes).
	 */
	#attachSyncTriggers(): void {
		if (this.#sync_triggers || typeof window === 'undefined') return;
		const run = () => {
			if (!this.#worker || this.#frozen || this.#destroyed) return;
			if (this.#config.hooks?.isLive?.()) return;
			if (Date.now() - this.#last_sync_at < DatabaseClient.#TRIGGER_SYNC_INTERVAL_MS) {
				return;
			}
			this.#backgroundSync();
		};
		const on_visibility = () => {
			if (document.visibilityState === 'visible') run();
		};
		window.addEventListener('online', run);
		if (typeof document !== 'undefined') {
			document.addEventListener('visibilitychange', on_visibility);
		}
		this.#sync_triggers = () => {
			window.removeEventListener('online', run);
			if (typeof document !== 'undefined') {
				document.removeEventListener('visibilitychange', on_visibility);
			}
		};
	}

	/**
	 * Pull every change since the stored cursor, without blocking the caller.
	 * `synced` turns true only after a run that caught every entity up: a run
	 * that failed, stopped early, or was skipped (another tab held the sync)
	 * leaves it as it was.
	 *
	 * A `boot` sync that did not catch up is retried once, shortly after: with
	 * a dedicated worker per tab, the boot sync of a second tab is skipped
	 * while the first tab's holds the lock, and no trigger may follow for a
	 * long time.
	 */
	#backgroundSync(boot = false): void {
		const worker = this.#worker;
		if (!worker) return;
		this.#last_sync_at = Date.now();
		this.#syncing = true;
		worker
			.sync()
			.then(({ caught_up }) => {
				if (this.#destroyed) return;
				if (caught_up) {
					this.#synced = true;
				} else if (
					boot &&
					!this.#frozen &&
					this.#worker === worker &&
					!this.#sync_retry_timer
				) {
					this.#sync_retry_timer = setTimeout(() => {
						this.#sync_retry_timer = null;
						if (this.#destroyed || this.#frozen) return;
						this.#backgroundSync();
					}, DatabaseClient.#BOOT_SYNC_RETRY_MS);
				}
			})
			.catch(() => {})
			.finally(() => {
				if (!this.#destroyed) this.#syncing = false;
			});
	}

	#cancelSyncRetry(): void {
		if (!this.#sync_retry_timer) return;
		clearTimeout(this.#sync_retry_timer);
		this.#sync_retry_timer = null;
	}

	// -----------------------------------------------------------------------
	// CRUD
	// -----------------------------------------------------------------------

	/**
	 * Create a new entity. Fields with a `.default(...)` may be omitted.
	 *
	 * Waits for an in-flight `init()`; rejects with a 503 `worker_unavailable`
	 * when the client has no worker (never initialized, SSR, or destroyed).
	 */
	async create<K extends keyof T & string>(
		entity_type: K,
		data: CreateInput<T[K]>,
	): Promise<Database.Entity<T[K]>> {
		const worker = await this.#requireWorker();
		let result: Record<string, unknown>;
		try {
			result = await worker.create(entity_type, data as Record<string, unknown>);
		} catch (error) {
			throw DelightError.fromWorker(error) ?? error;
		}
		const id = result[this.#config.tables[entity_type].config.primary_key] as
			| string
			| number;
		this.#invalidateEntity(entity_type, id);
		this.#config.hooks?.onEntityChange?.({
			type: 'create',
			entity_type,
			id,
			data: result,
		});
		return result as Database.Entity<T[K]>;
	}

	/**
	 * The reactive read handle for a single entity — cached per `type:id`, so
	 * every call site (load functions, components, repeated `$derived` runs)
	 * shares one instance.
	 *
	 * **Reading:** `db.get('post', id).value` in a template/`$derived` is live —
	 * it auto-loads on first read and updates on mutations, websocket pushes
	 * and background refreshes. For a non-undefined awaited form use
	 * `$derived(await db.get('post', id).load())`.
	 *
	 * **SSR:** call `.load()` in a `+page.ts` load. On the server it reads
	 * through the SvelteKit `fetch` passed to the client config; when the load
	 * re-runs in the browser it reads through the worker — the IndexedDB cache
	 * when the row is there, otherwise one more request:
	 *
	 * ```ts
	 * // +page.ts
	 * export const load: PageLoad = async ({ params, parent }) => {
	 *   const { db } = await parent();
	 *   const post = await db.get('post', params.post_id).load();
	 *   return { post };
	 * };
	 * ```
	 *
	 * For editing (drafts, save/reset, dirty-tracking) use {@link entity}.
	 */
	get<K extends keyof T & string>(
		entity_type: K,
		id: string | number,
	): EntityHandle<T[K], K> {
		const key = `${entity_type}:${id}`;
		const cached = this.#get_cache.get(key);
		if (cached) {
			// Re-insert to mark as recently used (Map preserves insertion order)
			this.#get_cache.delete(key);
			this.#get_cache.set(key, cached);
			return cached as EntityHandle<T[K], K>;
		}
		if (this.#get_cache.size >= DatabaseClient.#HANDLE_CACHE_LIMIT) {
			// Evict the least recently used handle that has no active reactive
			// listener — a live handle must never be discarded from under its
			// subscribers, so when everything is live nothing is evicted.
			for (const [k, h] of this.#get_cache) {
				if (!h.live) {
					this.#get_cache.delete(k);
					break;
				}
			}
		}
		const handle = new EntityHandle<T[K], K>(entity_type, id, {
			getWorker: () => this.#worker,
			whenReady: () => this.#ready_promise,
			// Only with a configured fetch: without one the handle has no fetch
			// path at all (it waits for the worker).
			fetch: this.#config.fetch ? this.#fetchWithHeaders : undefined,
			trackVersion: (t, i) => this.#trackEntity(t, i),
			// The worker refreshed the row in the background: readers refetch it.
			onRefresh: (t, i) => this.#invalidateEntity(t, i),
			skipBackgroundRefresh: () => this.#config.hooks?.isLive?.() ?? false,
			isFrozen: () => this.#frozen,
			release: () => {
				if (this.#get_cache.get(key) === (handle as EntityHandle)) {
					this.#get_cache.delete(key);
				}
			},
			onLive: (live) => {
				if (live) this.#live_gets.add(handle as EntityHandle);
				else this.#live_gets.delete(handle as EntityHandle);
			},
		});
		this.#get_cache.set(key, handle as EntityHandle);
		return handle;
	}

	/**
	 * Optimistically patch a document in the LOCAL search index only — no
	 * server write. Live search subscriptions re-run immediately, so list UIs
	 * reflect the change within a frame. Use when the authoritative write goes
	 * through a custom endpoint (whose websocket echo then replaces this
	 * overlay with the real row) — calling `update()` as well would double the
	 * server writes and can race the endpoint's own state reads.
	 * No-op (returns false) when the entity runs in server search mode.
	 */
	async applyLocalPatch<K extends keyof T & string>(
		entity_type: K,
		id: string | number,
		patch: Partial<Database.Entity<T[K]>>,
	): Promise<boolean> {
		if (!this.#worker) return false;
		const applied = await this.#worker.applyLocalPatch(
			entity_type,
			id,
			patch as Record<string, unknown>,
		);
		if (applied) this.#invalidateEntity(entity_type, id);
		return applied;
	}

	/**
	 * Update an entity with a patch — nested objects may be partial, the
	 * server deep-merges them. Optimistically updates the local index.
	 *
	 * Waits for an in-flight `init()`; rejects with a 503 `worker_unavailable`
	 * when the client has no worker (never initialized, SSR, or destroyed).
	 */
	async update<K extends keyof T & string>(
		entity_type: K,
		id: string | number,
		data: UpdatePatch<T[K]>,
	): Promise<Database.Entity<T[K]>> {
		const worker = await this.#requireWorker();
		let result: Record<string, unknown>;
		try {
			result = await worker.update(entity_type, id, data as Record<string, unknown>);
		} catch (error) {
			throw DelightError.fromWorker(error) ?? error;
		}
		this.#invalidateEntity(entity_type, id);
		this.#config.hooks?.onEntityChange?.({
			type: 'update',
			entity_type,
			id,
			data: result,
		});
		return result as Database.Entity<T[K]>;
	}

	/**
	 * Delete an entity. Optimistically removes from local index.
	 *
	 * Waits for an in-flight `init()`; rejects with a 503 `worker_unavailable`
	 * when the client has no worker (never initialized, SSR, or destroyed).
	 */
	async delete<K extends keyof T & string>(
		entity_type: K,
		id: string | number,
	): Promise<void> {
		const worker = await this.#requireWorker();
		try {
			await worker.delete(entity_type, id);
		} catch (error) {
			throw DelightError.fromWorker(error) ?? error;
		}
		this.#invalidateEntity(entity_type, id);
		this.#config.hooks?.onEntityChange?.({
			type: 'delete',
			entity_type,
			id,
		});
	}

	// -----------------------------------------------------------------------
	// Offline outbox
	// -----------------------------------------------------------------------

	#foreground_drain: (() => void) | null = null;

	/**
	 * Drain when the app comes back to the foreground, and send at once when
	 * the network comes back.
	 *
	 * The worker drains on its own 30s tick; the foreground drain covers the
	 * case that misses — a phone that was asleep, where the connection never
	 * "changed" but a lot of wall time passed. It honors the queue's backoff.
	 * `online` does not: the backoff was earned while offline, so the worker
	 * skips it. The worker listens for `online` itself, but a SharedWorker does
	 * not always get the event, so the tab passes its own on.
	 */
	#attachForegroundDrain(): void {
		if (this.#foreground_drain || typeof document === 'undefined') return;
		const listener = () => {
			if (document.visibilityState !== 'visible') return;
			void this.#worker?.drainOutbox().catch(() => {});
		};
		const on_online = () => {
			void this.#worker?.retryOutboxNow().catch(() => {});
		};
		document.addEventListener('visibilitychange', listener);
		if (typeof window !== 'undefined') window.addEventListener('online', on_online);
		this.#foreground_drain = () => {
			document.removeEventListener('visibilitychange', listener);
			if (typeof window !== 'undefined') window.removeEventListener('online', on_online);
		};
	}

	/**
	 * Re-queue a failed mutation. It keeps its `op_id` — so the server still
	 * applies it exactly once — but takes a new place at the **back** of the
	 * queue, behind anything enqueued since it failed.
	 */
	async retryFailed(op_id: string): Promise<boolean> {
		if (!this.#worker) return false;
		return this.#worker.retryFailed(op_id);
	}

	/**
	 * Drop a failed mutation permanently. Its optimistic local state was
	 * already rolled back when the server rejected it (a rejected create's row
	 * removed, a rejected update or delete refetched from the server), so this
	 * only clears the entry from {@link failed}.
	 */
	async discardFailed(op_id: string): Promise<boolean> {
		if (!this.#worker) return false;
		return this.#worker.discardFailed(op_id);
	}

	/** Attempt to send everything queued, now. */
	async drainOutbox(): Promise<void> {
		await this.#worker?.drainOutbox();
	}

	/**
	 * Upload an image file. POSTs multipart form data to `/api/image`; the
	 * server runs the full processing pipeline (variants, thumbhash, EXIF)
	 * and returns the resulting image record.
	 *
	 * Pass an `onProgress` callback for upload progress (0..1). Progress
	 * reflects the HTTP upload only — server-side processing continues in
	 * the background after the upload completes and can be tracked via the
	 * image entity's `processing_status` field.
	 */
	async uploadImage(
		file: File | Blob,
		options?: {
			caption?: string;
			file_name?: string;
			fields?: Record<string, string>;
			onProgress?: (fraction: number) => void;
		},
	): Promise<Record<string, unknown>> {
		const form = new FormData();
		form.append('file', file, options?.file_name);
		if (options?.caption !== undefined) form.append('caption', options.caption);
		for (const [k, v] of Object.entries(options?.fields ?? {})) {
			form.append(k, v);
		}

		if (options?.onProgress && typeof XMLHttpRequest !== 'undefined') {
			return new Promise<Record<string, unknown>>((resolve, reject) => {
				const xhr = new XMLHttpRequest();
				xhr.open('POST', '/api/image');
				for (const [name, value] of Object.entries(this.#config.headers ?? {})) {
					xhr.setRequestHeader(name, value);
				}
				xhr.responseType = 'json';
				xhr.upload.onprogress = (e) => {
					if (e.lengthComputable) options.onProgress!(e.loaded / e.total);
				};
				xhr.onerror = () =>
					reject(new DelightError({ message: 'Upload failed', status: 0 }));
				xhr.onload = () => {
					if (xhr.status >= 200 && xhr.status < 300) {
						resolve(xhr.response as Record<string, unknown>);
					} else {
						const body = xhr.response as {
							message?: string;
							status?: number;
							code?: string;
							detail?: string;
						} | null;
						reject(
							new DelightError({
								message: body?.message ?? xhr.statusText,
								status: body?.status ?? xhr.status,
								code: body?.code,
								detail: body?.detail,
							}),
						);
					}
				};
				xhr.send(form);
			});
		}

		const response = await fetch('/api/image', {
			method: 'POST',
			body: form,
			headers: { ...this.#config.headers },
		});
		if (!response.ok) {
			const body = (await response.json().catch(() => null)) as {
				message?: string;
				status?: number;
				code?: string;
				detail?: string;
			} | null;
			throw new DelightError({
				message: body?.message ?? response.statusText,
				status: body?.status ?? response.status,
				code: body?.code,
				detail: body?.detail,
			});
		}
		return (await response.json()) as Record<string, unknown>;
	}

	// -----------------------------------------------------------------------
	// Entity state (reactive singleton wrapper)
	// -----------------------------------------------------------------------

	/**
	 * Reactive edit-form wrapper for a single entity (cached per `entity:id`
	 * on this client). Adds dirty-tracking, save/reset/delete, and
	 * saving/loading/error state on top of the underlying entity cache.
	 *
	 * **SSR pattern — preload in `+page.ts`, read in the component.**
	 * The same `DatabaseClient` is used by both, so `db.entity(...)` in the
	 * component returns the instance already loaded in the load function:
	 *
	 * ```ts
	 * // +page.ts
	 * export const load: PageLoad = async ({ params, parent }) => {
	 *   const { db } = await parent();
	 *   const person = db.entity('person', params.person_id);
	 *   await person.load();
	 *   if (!person.loaded) error(404, 'Not found');
	 *   return {};
	 * };
	 *
	 * // +page.svelte
	 * const person = $derived(db.entity('person', page.params.person_id));
	 * ```
	 *
	 * Server-side the load uses the `fetch` passed to `DatabaseClient`
	 * (carrying auth cookies). On client hydration the load runs again but
	 * reuses the SSR'd fetch response via SvelteKit's fetch cache, then
	 * populates the same entity cache so the component reads it synchronously.
	 *
	 * **New-entity pattern.** Omit the id (and pass default fields as
	 * `initial_data` if needed) — `save()` will `create` on the server and
	 * attach the returned id to the wrapper.
	 */
	entity<K extends keyof T & string>(
		entity_type: K,
		id?: string | number,
		initial_data?: Partial<Database.Entity<T[K]>>,
	): EntityState<T[K], K> {
		const key = `${entity_type}:${id ?? ''}`;
		// A draft (no id) is never cached: two "new post" forms must not share
		// one instance, and abandoned drafts must not pile up. It joins the
		// cache under its real id once `save()` creates it.
		const cached = id === undefined ? undefined : this.#entity_cache.get(key);
		if (cached) {
			// Re-insert to mark as recently used (Map preserves insertion order)
			this.#entity_cache.delete(key);
			this.#entity_cache.set(key, cached);
			return cached as EntityState<T[K], K>;
		}
		if (this.#entity_cache.size >= DatabaseClient.#HANDLE_CACHE_LIMIT) {
			// Evict the least recently used instance with no unsaved work.
			// `untrack` keeps the scan from registering reactive reads (this
			// method is called from `$derived`) — `has_changes` would otherwise
			// subscribe the caller to every scanned instance and auto-load them.
			untrack(() => {
				for (const [k, s] of this.#entity_cache) {
					if (!s.has_changes && !s.saving) {
						this.#entity_cache.delete(k);
						break;
					}
				}
			});
		}

		const table = this.#config.tables[entity_type];
		const instance = new EntityState<T[K], K>(entity_type, id, {
			worker: this.#worker,
			getWorker: () => this.#worker,
			whenReady: () => this.#ready_promise,
			fetch: this.#fetchWithHeaders,
			wrapFetch: (fetch) => this.#withHeaders(fetch),
			initial_data,
			primary_key: table.config.primary_key,
			form: table.form as T[K]['form'],
			// Pre-hydration (SSR + initial client load) we want the SvelteKit
			// fetch so SSR + hydration share a single response; after the
			// first client navigation we want the worker's IDB cache.
			prefer_fetch: () => !this.#hydrated,
			// When the app's change feed is live (websocket connected, or
			// briefly dropped within the grace window) the worker skips its
			// safety-net stale refresh — IDB is authoritative.
			skip_background_refresh: () => this.#config.hooks?.isLive?.() ?? false,
			frozen: () => this.#frozen,
			onChange: (event) => {
				// Keep the instance cache in sync with the entity's lifecycle:
				// on create, cache the draft under its new id; on delete, drop
				// the entry entirely. Also bump the version map so any `db.get`
				// readers for the same id re-fetch.
				if (event.type === 'create') {
					this.#entity_cache.set(`${entity_type}:${event.id}`, instance as EntityState);
				} else if (event.type === 'delete') {
					this.#entity_cache.delete(`${entity_type}:${event.id}`);
				}
				this.#invalidateEntity(entity_type, event.id);
				this.#config.hooks?.onEntityChange?.({
					...event,
					entity_type,
				});
			},
		});
		if (id !== undefined) this.#entity_cache.set(key, instance as EntityState);
		return instance;
	}

	// -----------------------------------------------------------------------
	// List
	// -----------------------------------------------------------------------

	/**
	 * The reactive list/search handle for an entity type — the one list API.
	 *
	 * **Live:** read `hits`/`items`/`count` in a template and the handle
	 * subscribes, re-running the query whenever the local index changes (and
	 * tearing down when nothing reads it anymore). `query` is live and has
	 * sensible defaults (order by `updated_at` DESC, limit 100): mutate fields
	 * (`posts.query.term = 'x'`), bind to them
	 * (`<Input bind:value={posts.query.term} />`), or pass a function to drive
	 * the query from other reactive state. `loadMore()` grows the window.
	 *
	 * **One-shot:** `await db.list('post', { term }).load()` resolves with a
	 * {@link SearchResult} without starting a subscription — including on SSR,
	 * where the query is answered via the configured `fetch`.
	 *
	 * Queries are routed like every read: answered locally once the entity's
	 * synced window covers the whole table, by the server until then. Force a
	 * side per query with `source: 'client' | 'server'`; the handle's `mode`
	 * reports which side answered the current results.
	 *
	 * Handles for identical static queries are cached and shared; a function
	 * query gets its own handle per call.
	 *
	 * Documents are the sparse projection (searchable fields only) unless the
	 * query literal carries `sparse: false`, which the server answers with full
	 * entities — `hits`, `items` and `load()` are typed accordingly. Only a
	 * literal narrows: a query held in a `Database.SearchQuery` variable widens
	 * `sparse` to `boolean` and keeps the sparse type.
	 */
	list<K extends keyof T & string, Q extends ListQueryInit<T[K]>>(
		entity_type: K,
		query?: Q & ValidQueryInit<Q>,
		options?: ListOptions,
	): ListHandle<T[K], K, ListDocument<T[K], Q>> {
		// `handle` is assigned before any of these callbacks can run: they fire
		// from the handle's deferred start and its stop.
		let handle: ListHandle<T[K], K, ListDocument<T[K], Q>>;
		const deps = (release: () => void) => ({
			getWorker: () => this.#worker,
			whenReady: () => this.#ready_promise,
			fetch: this.#fetchWithHeaders,
			isFrozen: () => this.#frozen,
			release,
			onLive: (live: boolean) => {
				if (live) this.#live_lists.add(handle as ListHandle);
				else this.#live_lists.delete(handle as ListHandle);
			},
			debounce: options?.debounce,
			clientId: () => this.#client_lock?.name,
		});
		// Function-form queries are reactive per call site — never shared.
		if (typeof query === 'function') {
			handle = new ListHandle<T[K], K, ListDocument<T[K], Q>>(
				entity_type,
				deps(() => {}),
				query as ListQueryInit<T[K]>,
			);
			return handle;
		}
		const input = (query ?? {}) as SearchQueryInput;
		// `source` never reaches the wire, so the encoded query omits it — but
		// `{ term }` and `{ term, source: 'server' }` are answered differently
		// and must not share a handle.
		const key = `${entity_type}?source=${input.source ?? 'auto'}&${encodeSearchQuery(input).toString()}`;
		const cached = this.#list_cache.get(key);
		if (cached) {
			// Re-insert to mark as recently used (Map preserves insertion order)
			this.#list_cache.delete(key);
			this.#list_cache.set(key, cached);
			return cached as ListHandle<T[K], K, ListDocument<T[K], Q>>;
		}
		if (this.#list_cache.size >= DatabaseClient.#HANDLE_CACHE_LIMIT) {
			// Same policy as `get`: handles used only through `.load()` never
			// subscribe, so they never release themselves — evict the least
			// recently used one that no reactive listener holds.
			for (const [k, h] of this.#list_cache) {
				if (!h.live) {
					this.#list_cache.delete(k);
					break;
				}
			}
		}
		handle = new ListHandle<T[K], K, ListDocument<T[K], Q>>(
			entity_type,
			deps(() => {
				if (this.#list_cache.get(key) === (handle as ListHandle)) {
					this.#list_cache.delete(key);
				}
			}),
			query as ListQueryInit<T[K]>,
		);
		this.#list_cache.set(key, handle as ListHandle);
		return handle;
	}

	// -----------------------------------------------------------------------
	// Lifecycle
	// -----------------------------------------------------------------------

	/**
	 * Sign-out data wipe: freeze first, then delete everything persisted.
	 *
	 * Wipes all locally persisted data (the IndexedDB entity cache, sync
	 * metadata, and the search-index postings stores — one database per
	 * `db_name`) so nothing searchable remains on disk after sign-out.
	 *
	 * **No UI flashes.** The app navigates away after this resolves;
	 * navigation is the app's job, not this library's. Between the call and
	 * that navigation nothing repaints: the client freezes synchronously
	 * before any async work, so no list handle receives empty results, no
	 * entity handle flips to `undefined`, and no subscriber notification
	 * fires — displayed values stay exactly as they are.
	 *
	 * Under a SharedWorker the wipe applies to every tab on this `db_name` by
	 * design (sign-out is account-level); dedicated-Worker peers are told over
	 * the broadcast channel and drop their state just as silently, and so are
	 * the workers of the sibling databases below (other tabs on other orgs). With no
	 * worker (SSR / pre-init) there is nothing persisted — this just freezes,
	 * clears the in-memory caches, and resolves.
	 *
	 * The client is inert afterwards; a later `init()` (fresh sign-in)
	 * un-freezes and works normally.
	 *
	 * **Sibling databases.** Only the current `db_name` is wiped by default. An
	 * app that scopes `db_name` per org (`db_name: `app-${org_id}`` — the
	 * documented pattern) has one database per org the user visited, and the
	 * others survive sign-out. Pass `databases` to take them too: an array of
	 * names, or a predicate run over `indexedDB.databases()`:
	 *
	 * ```ts
	 * await db.signOut({ databases: (name) => name.startsWith('app-') });
	 * ```
	 *
	 * Sibling deletes are best-effort and run after the current database's
	 * wipe: a database another tab still holds open blocks indefinitely, so
	 * each delete is bounded by a short timeout and its failure ignored —
	 * sign-out can never hang on one. Where `indexedDB.databases()` is
	 * unavailable, the predicate form has nothing to enumerate and only the
	 * current database is wiped.
	 */
	async signOut(options?: {
		/**
		 * Sibling databases to delete alongside the current one — an explicit
		 * list of `db_name`s, or a predicate over the names `indexedDB` reports.
		 * The current `db_name` is always handled by the wipe itself.
		 */
		databases?: string[] | ((name: string) => boolean);
	}): Promise<void> {
		// 1. Freeze — synchronously, before any await. From this line on no
		//    version bump, refresh proxy, or late-arriving result can repaint.
		this.#frozen = true;
		this.#detachHooks();
		this.#sync_triggers?.();
		this.#sync_triggers = null;
		if (this.#hydrate_timer) {
			clearTimeout(this.#hydrate_timer);
			this.#hydrate_timer = null;
		}
		this.#cancelSyncRetry();

		// 2. Silence the worker, then wipe the IndexedDB database. An init (a
		//    setScope) still in flight finishes first: mid-switch there is no
		//    worker yet, and the new scope's database would survive the wipe.
		//    The freeze keeps that init from bringing the client back.
		await this.#ready_promise?.catch(() => {});
		if (this.#worker) {
			await this.#worker.wipe();
		}

		// 2b. Other scopes' databases (the per-org `db_name` pattern). After the
		//     wipe, never before — the freeze must not wait on a database some
		//     other tab is still holding open.
		if (options?.databases && typeof indexedDB !== 'undefined') {
			await deleteSiblingDatabases(this.#config.db_name, options.databases);
		}

		// 3. Clear the client caches. The frozen guards keep this quiet: any
		//    effect the version-map clear wakes hits a frozen no-op fetch.
		this.#entity_cache.clear();
		this.#get_cache.clear();
		this.#list_cache.clear();
		this.#resetEntityVersions();
		this.#handles_db_name = null;
		this.#status = 'signed_out';
		this.#syncing = false;
		this.#synced = false;
		this.#hydrated = false;
	}

	/**
	 * Change scope (e.g. user switches org). Clears cache and re-initializes.
	 * There is one worker per `db_name`: this client unhooks from the old
	 * scope's worker and releases it (other tabs on that scope keep it,
	 * untouched), then connects to the new scope's worker. Other tabs are not
	 * affected.
	 *
	 * Pass `hooks` when the live channel is scoped too (a websocket per org):
	 * the previous hooks are unsubscribed and the new ones registered. Pass
	 * `headers` when they name the scope (`{ 'Org-ID': org_id }`): they
	 * replace `config.headers`.
	 */
	async setScope(
		db_name: string,
		options?: { hooks?: DatabaseClientHooks; headers?: Record<string, string> },
	): Promise<void> {
		// The handle caches are kept until `init()` completes: it clears and
		// restarts the handles still on screen against the new scope, and drops
		// the rest.
		this.#resetEntityVersions();
		if (this.#hydrate_timer) {
			clearTimeout(this.#hydrate_timer);
			this.#hydrate_timer = null;
		}
		this.#cancelSyncRetry();
		this.#hydrated = false;
		this.#status = 'idle';
		this.#syncing = false;
		this.#synced = false;
		this.#config.db_name = db_name;
		if (options && 'hooks' in options) {
			this.#detachHooks();
			this.#config.hooks = options.hooks;
		}
		if (options && 'headers' in options) this.#config.headers = options.headers;
		await this.init();
	}

	/**
	 * Cleanup — disconnects from the worker, clears subscriptions. Other
	 * clients in the same tab keep working: the tab's worker connection is
	 * closed only when the last client holding it is destroyed.
	 */
	async destroy(): Promise<void> {
		this.#destroyed = true;
		// Nothing left to wait for: a handle that outlives the client must fall
		// straight through to its fetch path rather than await a dead init.
		this.#ready_promise = null;
		this.#detachHooks();
		this.#sync_triggers?.();
		this.#sync_triggers = null;
		this.#foreground_drain?.();
		this.#foreground_drain = null;
		this.#entity_cache.clear();
		this.#get_cache.clear();
		this.#list_cache.clear();
		this.#resetEntityVersions();
		if (this.#hydrate_timer) {
			clearTimeout(this.#hydrate_timer);
			this.#hydrate_timer = null;
		}
		this.#cancelSyncRetry();
		// Any init in flight is superseded: it attaches nothing, and whatever it
		// acquires is released below.
		this.#init_epoch++;
		// Writes from here on reject with a 503 instead of reaching the worker.
		this.#worker = null;
		// On the switch queue, after any acquire or leave in flight, so the
		// hold is released exactly once. The leave unhooks this client's
		// listeners and closes the port (this tab's, for a SharedWorker) only
		// when no other client in the tab still holds it. A SharedWorker's
		// state belongs to all its tabs, and a dedicated one's to every client
		// in this tab: only the last holder of a dedicated Worker tears its
		// state down (it is terminated on release anyway).
		const release = this.#worker_switch.then(() => this.#leaveWorker());
		this.#worker_switch = release.catch(() => {});
		// Taken now, so an `init()` issued meanwhile holds a lock of its own.
		const lock = this.#client_lock;
		this.#client_lock = null;
		await release.catch(() => {});
		// After the leave unhooked this client: nothing of it is left to sweep.
		lock?.release();
		this.#error = null;
		this.#status = 'idle';
		this.#syncing = false;
		this.#synced = false;
	}

	// -----------------------------------------------------------------------
	// Private
	// -----------------------------------------------------------------------

	/**
	 * The worker for a write. Waits for an in-flight `init()` (rethrowing its
	 * failure), and throws a 503 when there is no worker at all — a write that
	 * resolved `undefined` without reaching anything would look like success.
	 */
	async #requireWorker(): Promise<Remote<DatabaseWorker>> {
		const ready = this.#ready_promise;
		if (ready) {
			try {
				await ready;
			} catch (error) {
				throw DelightError.fromWorker(error) ?? DelightError.from(error);
			}
		}
		if (!this.#worker) {
			throw new DelightError({
				message:
					'The database client has no worker. Call `await db.init()` in the browser before writing (and not after `destroy()`).',
				status: 503,
				code: 'worker_unavailable',
			});
		}
		return this.#worker;
	}

	/** Register a reactive read for `entity_type:id`. */
	#trackEntity(entity_type: string, id: string | number): void {
		// Outside a reactive context nothing could re-run, and a cell nothing
		// subscribes to would never be dropped.
		if (!$effect.tracking()) return;
		const key = `${entity_type}:${id}`;
		let cell = this.#entity_versions.get(key);
		if (!cell) {
			const created = versionCell(() => {
				if (this.#entity_versions.get(key) === created) this.#entity_versions.delete(key);
			});
			cell = created;
			this.#entity_versions.set(key, cell);
		}
		cell.track();
	}

	/** Bump the version for `entity_type:id`, re-running its reactive readers. */
	#invalidateEntity(entity_type: string, id: string | number): void {
		// Frozen (sign-out): version bumps would wake reactive readers and
		// repaint — the whole point of the freeze is that nothing does.
		if (this.#frozen) return;
		this.#entity_versions.get(`${entity_type}:${id}`)?.bump();
	}

	/**
	 * Wake every reader of every version, then forget the cells: each reader
	 * re-runs, reads again, and registers a fresh cell.
	 */
	#resetEntityVersions(): void {
		for (const cell of this.#entity_versions.values()) cell.bump();
		this.#entity_versions.clear();
	}

	/**
	 * Hold a Web Lock named for this client for as long as it lives. The
	 * worker's dead-tab sweep drops this client's subscriptions and listeners
	 * only once the lock is gone, which happens when the tab closes or
	 * crashes, on `destroy()`, or for the worker this client switched away
	 * from; a tab that is merely paused keeps it.
	 */
	#holdClientLock(): void {
		if (this.#client_lock) return;
		const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
		if (!locks) return;
		const name = `delightstack-database-client:${crypto.randomUUID()}`;
		let release: () => void = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		locks.request(name, () => held).catch(() => {});
		this.#client_lock = { name, release };
	}
}

/** A reactive version for one `type:id` (see `#entity_versions`). */
interface VersionCell {
	/** Register the current reaction as a reader. */
	track: () => void;
	/** Re-run every reader. */
	bump: () => void;
}

/**
 * A {@link VersionCell}; `onIdle` runs once its last reader has gone.
 *
 * Built on `createSubscriber` rather than a `$state` counter: the cell is
 * created during its first reader's run, and Svelte does not record a read of
 * state created in the same run as a dependency, so that reader would never
 * re-run.
 */
function versionCell(onIdle: () => void): VersionCell {
	let notify: (() => void) | undefined;
	const track = createSubscriber((update) => {
		notify = update;
		return () => {
			notify = undefined;
			onIdle();
		};
	});
	return { track, bump: () => notify?.() };
}
