import type { RequestEvent } from '@sveltejs/kit';
import type { Database } from '../schema/schema.js';
import type { DatabaseSyncResponse } from './db.server.js';
import { DelightError, publicError, readJson } from '@delightstack/utilities';
import { decodeSearchQuery } from '../search-query.js';

/**
 * SvelteKit's `Handle`, written out: SvelteKit 2 exports the type from `@sveltejs/kit`
 * and SvelteKit 3 from `@sveltejs/kit/hooks`, and this package works with both.
 */
type Handle = (input: {
	event: RequestEvent;
	resolve: (event: RequestEvent) => Response | Promise<Response>;
}) => Response | Promise<Response>;

/**
 * One entity's member of a sync response. Type-only — `db.server` imports
 * `cloudflare:workers`, which does not resolve outside the Workers runtime.
 */
type SyncEntityResult = NonNullable<
	DatabaseSyncResponse<Record<string, Database.Table>>['entity'][string]
>;

// ---------------------------------------------------------------------------
// Type helpers
// ---------------------------------------------------------------------------

/** Entity input (without auto-managed fields) */
type EntityInput<T extends Database.Table> = Omit<
	Database.Entity<T>,
	'id' | 'created_at' | 'updated_at'
>;

// ---------------------------------------------------------------------------
// Hook context types
// ---------------------------------------------------------------------------

/** Context passed to `beforeCreate` hooks */
export interface BeforeCreateContext<T extends Database.Table> {
	/** The parsed entity data (validated via table.parse) */
	data: EntityInput<T>;
	/** The SvelteKit request event */
	event: RequestEvent;
}

/** Context passed to `beforeUpdate` hooks */
export interface BeforeUpdateContext<T extends Database.Table> {
	/** The entity ID from the URL */
	id: string;
	/** The raw partial update data from the request body */
	data: Record<string, unknown>;
	/** The existing entity fetched from the database */
	existing: Database.Entity<T>;
	/** The SvelteKit request event */
	event: RequestEvent;
}

/** Context passed to `beforeDelete` hooks */
export interface BeforeDeleteContext<T extends Database.Table> {
	/** The entity ID from the URL */
	id: string;
	/** The existing entity fetched from the database */
	existing: Database.Entity<T>;
	/** The SvelteKit request event */
	event: RequestEvent;
}

/** Context passed to `beforeGet` hooks */
export interface BeforeGetContext {
	/** The entity ID from the URL */
	id: string;
	/** The SvelteKit request event */
	event: RequestEvent;
}

/** Context passed to `beforeSync` hooks */
export interface BeforeSyncContext {
	/** The SvelteKit request event */
	event: RequestEvent;
}

/** Context passed to `beforeList` hooks */
export interface BeforeListContext {
	/** The decoded search query from URL params */
	query: Record<string, unknown>;
	/** The SvelteKit request event */
	event: RequestEvent;
}

/** Context passed to `afterCreate` and `afterUpdate` hooks */
export interface AfterWriteContext<T extends Database.Table> {
	/** The entity as returned from the database after the write */
	data: Database.Entity<T>;
	/** The SvelteKit request event */
	event: RequestEvent;
}

/** Context passed to `afterDelete` hooks */
export interface AfterDeleteContext {
	/** The entity ID that was deleted */
	id: string;
	/** The SvelteKit request event */
	event: RequestEvent;
}

// ---------------------------------------------------------------------------
// Hook definitions
// ---------------------------------------------------------------------------

/** Lifecycle hooks for a database entity route */
export interface DatabaseRouteHooks<T extends Database.Table> {
	/**
	 * Called before creating an entity. Throw to reject.
	 * Optionally return modified data to override what gets written.
	 */
	beforeCreate?: (
		ctx: BeforeCreateContext<T>,
	) => void | EntityInput<T> | Promise<void | EntityInput<T>>;

	/**
	 * Called before updating an entity. Throw to reject.
	 * The `existing` entity is pre-fetched so you can check ownership.
	 * Optionally return modified partial data to override the update.
	 */
	beforeUpdate?: (
		ctx: BeforeUpdateContext<T>,
	) => void | Record<string, unknown> | Promise<void | Record<string, unknown>>;

	/**
	 * Called before deleting an entity. Throw to reject.
	 * The `existing` entity is pre-fetched so you can check ownership.
	 */
	beforeDelete?: (ctx: BeforeDeleteContext<T>) => void | Promise<void>;

	/**
	 * Called before fetching a single entity by ID. Throw to reject.
	 */
	beforeGet?: (ctx: BeforeGetContext) => void | Promise<void>;

	/**
	 * Called before listing entities. Throw to reject.
	 * Optionally return a modified query to override the search parameters.
	 */
	beforeList?: (
		ctx: BeforeListContext,
	) => void | Record<string, unknown> | Promise<void | Record<string, unknown>>;

	/**
	 * Called before this entity type is included in a sync response. Throw to
	 * deny it — the type is dropped from the request forwarded to the database
	 * and comes back marked `denied: true`, which tells the client to stop
	 * backfilling it and route its queries to the server. The rest of the
	 * request syncs normally.
	 *
	 * This is the per-entity counterpart of the whole-request `sync.beforeSync`
	 * option, and the only place row-visibility rules can reach the sync
	 * endpoint: `beforeList` does NOT apply to it.
	 */
	beforeSync?: (ctx: BeforeSyncContext) => void | Promise<void>;

	/**
	 * Called after an entity is created. Use for side effects (logging, notifications, etc.).
	 * The write is already committed: an error thrown here is logged with
	 * `console.error` and the client still gets the created row.
	 */
	afterCreate?: (ctx: AfterWriteContext<T>) => void | Promise<void>;

	/**
	 * Called after an entity is updated. Use for side effects. An error thrown
	 * here is logged and the client still gets the updated row.
	 */
	afterUpdate?: (ctx: AfterWriteContext<T>) => void | Promise<void>;

	/**
	 * Called after an entity is deleted. Use for side effects. An error thrown
	 * here is logged and the client still gets its 204.
	 */
	afterDelete?: (ctx: AfterDeleteContext) => void | Promise<void>;
}

// ---------------------------------------------------------------------------
// Route config
// ---------------------------------------------------------------------------

/** Internal config stored per route (type-erased for the array) */
interface DatabaseRouteConfig {
	/** The base route path (e.g. `/api/person`) */
	route: string;
	/** The entity type name matching the key in your DatabaseConfig (e.g. `'person'`) */
	entity: string;
	/** The table definition created by `Database.table()` */
	table: Database.Table;
	/** Optional lifecycle hooks */
	hooks?: DatabaseRouteHooks<Database.Table>;
	/** The field an update may not find changed, see `DatabaseHandleOptions.version_fields` */
	version_field?: string;
}

// ---------------------------------------------------------------------------
// Handle options
// ---------------------------------------------------------------------------

/** Options for `createDatabaseHandle()` */
export interface DatabaseHandleOptions<
	Tables extends Record<string, Database.Table> = Record<string, Database.Table>,
> {
	/**
	 * Returns the database server instance for the current request.
	 * Return `undefined` if no database is available (e.g. no org selected).
	 */
	getDatabase: (event: RequestEvent) => DatabaseRpc | undefined;

	/**
	 * Tables to generate CRUD routes for at `/api/${entity}`. Use `hooks` to
	 * customize per-entity behavior.
	 */
	tables: Tables;

	/** Per-entity lifecycle hooks, keyed by entity name. */
	hooks?: { [K in keyof Tables]?: DatabaseRouteHooks<Tables[K]> };

	/**
	 * The field that says which version of a row this is, per entity, e.g.
	 * `{ document: 'rev' }`. `beforeUpdate` decides on a row read before the write;
	 * with this set, the write only goes through while the row still has the value of
	 * this field the hook saw. Otherwise it answers a 409 (`entity_changed`) and
	 * writes nothing, so of two updates made from the same version one is refused.
	 *
	 * Every write that matters must change the field: a counter the hook raises, or
	 * `updated_at`, which every change to the row moves.
	 */
	version_fields?: { [K in keyof Tables]?: keyof Database.Entity<Tables[K]> & string };

	/**
	 * Require an authenticated session (`event.locals.session`) for every
	 * route on all `tables` (list, get, create, update, delete) and for the
	 * sync endpoint. Defaults to `true`; a request without a session gets a
	 * 401 before any hook runs. Pass `false` for public reads, and guard the
	 * writes yourself in `beforeCreate` / `beforeUpdate` / `beforeDelete`.
	 */
	requireAuth?: boolean;

	/**
	 * The sync endpoint for client-side search index synchronization —
	 * enabled by default at `POST /api/sync` (the client's local search
	 * index depends on it). Pass `false` to disable, or an object to
	 * customize the path and/or add a `beforeSync` hook (e.g. for per-user
	 * authorization). Requires the database RPC to implement `sync()`.
	 *
	 * SECURITY: the sync endpoint returns the sparse (searchable) fields of
	 * ALL entities — row-level restrictions applied in `beforeList` hooks do
	 * NOT apply to it. When `requireAuth` is true (the default) it requires a
	 * session; for entities with per-user visibility use `beforeSync` — either
	 * this whole-request one, or `hooks[entity].beforeSync` to deny a single
	 * type (the rest of the request still syncs) — or opt them out of syncing
	 * with `search_mode: 'server'` on the client.
	 */
	sync?:
		| boolean
		| {
				path?: string;
				/** Called before serving a sync request. Throw to reject. */
				beforeSync?: (event: RequestEvent) => void | Promise<void>;
		  };
}

/**
 * Minimal interface for the database server RPC.
 * Compatible with `DurableObjectStub<DatabaseServer<Config>>`.
 */
interface DatabaseRpc {
	create(entity_type: string, data: unknown, options?: DatabaseWriteOptions): unknown;
	get(entity_type: string, id: string | number): unknown;
	list(entity_type: string, query: unknown): unknown;
	update(
		entity_type: string,
		id: string | number,
		data: unknown,
		options?: DatabaseWriteOptions,
	): unknown;
	delete(entity_type: string, id: string | number, options?: DatabaseWriteOptions): void;
	sync?(query?: unknown): unknown;
}

/**
 * The write options this handler forwards. Structurally a subset of the server's
 * `CreateOptions` — spelled out here because `db.server` imports
 * `cloudflare:workers`, which does not resolve outside the Workers runtime.
 */
interface DatabaseWriteOptions {
	op_id?: string;
	preserve_id?: boolean;
	expected?: Record<string, unknown>;
}

/**
 * The header a client uses to make a mutation idempotent.
 *
 * A header rather than a body field: the body is the entity, and every byte of
 * it goes through `table.parse()`. An `op_id` in there would have to be a schema
 * column in every table that wanted an outbox.
 */
export const OP_ID_HEADER = 'Operation-ID';

/** The `op_id` this request carries, if any. Blank and oversized values are ignored. */
function requestOpId(event: RequestEvent): string | undefined {
	const raw = event.request.headers.get(OP_ID_HEADER)?.trim();
	if (!raw || raw.length > 128) return undefined;
	return raw;
}

// ---------------------------------------------------------------------------
// File reference restrictions
// ---------------------------------------------------------------------------

/** The slice of a field definition the file check walks. */
type FieldShape = {
	type?: string;
	store?: string;
	stores?: string[];
	key_prefix?: string;
	properties?: Record<string, { _?: FieldShape } | undefined>;
	items?: { _?: FieldShape };
};

/**
 * Rejects a client-written file reference that names a store other than the
 * field's own `store` or one it lists in `stores`, or a key outside the field's
 * `key_prefix`.
 *
 * Apps pick the binding to read from or clean up in from `reference.store`, so
 * a client free to name any store (or any key) could point a row at another
 * tenant's object. Only the HTTP routes call this: server code writing through
 * the Durable Object stub is trusted. A partial reference counts too, because
 * an update merges it into the stored one.
 */
function checkClientFileReferences(
	field: FieldShape | undefined,
	value: unknown,
	path: string,
) {
	if (!field || value === null || typeof value !== 'object') return;
	if (field.type === 'file') {
		if (Array.isArray(value)) return;
		const reference = value as { store?: unknown; key?: unknown };
		if (reference.store !== undefined) {
			// The field's own default `store` is always allowed: every reference
			// the server wrote carries it, so a client sending one back names it.
			const allowed =
				typeof reference.store === 'string' &&
				(reference.store === field.store ||
					(field.stores ?? []).includes(reference.store));
			if (!allowed) {
				throw new DelightError({
					message: `'${path}' may not name the store '${String(reference.store)}'`,
					status: 400,
					code: 'file_store_not_allowed',
					detail: path,
				});
			}
		}
		if (
			field.key_prefix &&
			reference.key !== undefined &&
			(typeof reference.key !== 'string' || !reference.key.startsWith(field.key_prefix))
		) {
			throw new DelightError({
				message: `'${path}' must have a key starting with '${field.key_prefix}'`,
				status: 400,
				code: 'file_key_not_allowed',
				detail: path,
			});
		}
		return;
	}
	if (field.type === 'object' && field.properties && !Array.isArray(value)) {
		for (const [name, child] of Object.entries(field.properties)) {
			const child_value = (value as Record<string, unknown>)[name];
			if (child_value === undefined) continue;
			checkClientFileReferences(child?._, child_value, `${path}.${name}`);
		}
		return;
	}
	if (field.type === 'array' && field.items && Array.isArray(value)) {
		value.forEach((item, index) => {
			checkClientFileReferences(field.items?._, item, `${path}.${index}`);
		});
	}
}

/** Runs {@link checkClientFileReferences} over every top-level field in a body. */
function checkClientFiles(table: Database.Table, body: Record<string, unknown>) {
	const fields = table._ as Record<string, { _?: FieldShape } | undefined>;
	for (const [name, value] of Object.entries(body)) {
		if (value === undefined) continue;
		checkClientFileReferences(fields[name]?._, value, name);
	}
}

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------

function jsonResponse(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});
}

function errorResponse(error: unknown): Response {
	return publicError(error, '@delightstack/database').toResponse();
}

/** Reads a create or update body: a JSON object, anything else is a 400 */
async function readObject(event: RequestEvent): Promise<Record<string, unknown>> {
	const body = await readJson(event.request);
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		throw DelightError.badRequest('Request body must be a JSON object');
	}
	return body as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Route matching
// ---------------------------------------------------------------------------

type MatchedRoute = {
	config: DatabaseRouteConfig;
	/** The entity ID extracted from the URL (undefined for collection routes) */
	id: string | undefined;
};

function matchRoute(
	pathname: string,
	routes: DatabaseRouteConfig[],
): MatchedRoute | undefined {
	for (const config of routes) {
		const route = config.route.endsWith('/') ? config.route.slice(0, -1) : config.route;

		// Exact match → collection route (list/create)
		if (pathname === route || pathname === route + '/') {
			return { config, id: undefined };
		}

		// Route prefix + /id → entity route (get/update/delete)
		if (pathname.startsWith(route + '/')) {
			const rest = pathname.slice(route.length + 1);
			// Only match single-segment IDs (no nested sub-paths)
			if (rest && !rest.includes('/')) {
				try {
					return { config, id: decodeURIComponent(rest) };
				} catch {
					// Malformed percent-encoding — not a route we can serve
					return undefined;
				}
			}
		}
	}

	return undefined;
}

// ---------------------------------------------------------------------------
// Hook composition helpers
// ---------------------------------------------------------------------------

/** Rejects a request without `event.locals.session` with a 401. */
function requireSession(event: RequestEvent) {
	if (!(event.locals as { session?: unknown }).session) {
		throw new DelightError({
			message: 'Unauthorized',
			status: 401,
			code: 'unauthorized',
		});
	}
}

/** Wraps before{Create,Update,Delete} hooks to reject requests without a session. */
function withAuthGuards(
	hooks: DatabaseRouteHooks<Database.Table>,
): DatabaseRouteHooks<Database.Table> {
	return {
		...hooks,
		beforeCreate: async (ctx) => {
			requireSession(ctx.event);
			return hooks.beforeCreate?.(ctx);
		},
		beforeUpdate: async (ctx) => {
			requireSession(ctx.event);
			return hooks.beforeUpdate?.(ctx);
		},
		beforeDelete: async (ctx) => {
			requireSession(ctx.event);
			return hooks.beforeDelete?.(ctx);
		},
	};
}

// ---------------------------------------------------------------------------
// Operation handlers
// ---------------------------------------------------------------------------

async function handleList(
	db: DatabaseRpc,
	route: DatabaseRouteConfig,
	event: RequestEvent,
): Promise<Response> {
	// decodeSearchQuery is the symmetric counterpart of the client's
	// encodeSearchQuery — it JSON/number-parses structured search params instead
	// of passing raw strings through
	let query = decodeSearchQuery(event.url.searchParams) as Record<string, unknown>;

	if (route.hooks?.beforeList) {
		const result = await route.hooks.beforeList({ query, event });
		if (result && typeof result === 'object') {
			query = result;
		}
	}

	const data = await db.list(route.entity, query);
	return jsonResponse(data);
}

async function handleCreate(
	db: DatabaseRpc,
	route: DatabaseRouteConfig,
	event: RequestEvent,
): Promise<Response> {
	const raw_body = await readObject(event);

	// A client-minted primary key is honoured rather than stripped. An offline
	// create has to know its row's identity before it reaches the server,
	// because the edits queued behind it already name it — see the outbox in
	// the README. Only string keys: a numeric key is the database's to assign.
	const primary_key = route.table.config.primary_key || 'id';
	const supplied_key =
		route.table.config.primary_key_type === 'string' &&
		typeof raw_body[primary_key] === 'string' &&
		(raw_body[primary_key] as string).length > 0
			? (raw_body[primary_key] as string)
			: undefined;

	// Parse through the table's schema for an early 400 without an RPC round trip
	let data: Record<string, unknown>;
	try {
		const parsed = route.table.parse({
			...raw_body,
			// Provide temp values for auto-managed fields so parse() succeeds
			[primary_key]:
				supplied_key ?? (route.table.config.primary_key_type === 'string' ? '_temp_' : 0),
			created_at: Date.now(),
			updated_at: Date.now(),
		});
		// Strip auto-managed fields — the DB will set them
		const {
			[primary_key]: _id,
			created_at: _ca,
			updated_at: _ua,
			...rest
		} = parsed as Record<string, unknown>;
		data = rest;
		if (supplied_key !== undefined) data[primary_key] = supplied_key;
	} catch (error) {
		throw DelightError.from(error);
	}
	// Before the hooks: what a hook returns is the app's own choice, not the client's
	checkClientFiles(route.table, data);

	if (route.hooks?.beforeCreate) {
		const result = await route.hooks.beforeCreate({
			data: data as EntityInput<Database.Table>,
			event,
		});
		if (result && typeof result === 'object') {
			data = result as Record<string, unknown>;
		}
	}

	const created = await db.create(route.entity, data, {
		op_id: requestOpId(event),
		...(supplied_key !== undefined ? { preserve_id: true } : {}),
	});

	// The row is committed: a failing side effect must not tell the client it
	// was not, or its outbox retries the write and the hook runs again
	if (route.hooks?.afterCreate) {
		try {
			await route.hooks.afterCreate({
				data: created as Database.Entity<Database.Table>,
				event,
			});
		} catch (error) {
			console.error(
				`[@delightstack/database] afterCreate failed for '${route.entity}'`,
				error,
			);
		}
	}

	return jsonResponse(created);
}

async function handleGet(
	db: DatabaseRpc,
	route: DatabaseRouteConfig,
	id: string,
	event: RequestEvent,
): Promise<Response> {
	if (route.hooks?.beforeGet) {
		await route.hooks.beforeGet({ id, event });
	}

	const data = await db.get(route.entity, id);
	return jsonResponse(data);
}

async function handleUpdate(
	db: DatabaseRpc,
	route: DatabaseRouteConfig,
	id: string,
	event: RequestEvent,
): Promise<Response> {
	let data = await readObject(event);
	// Before the hooks: what a hook returns is the app's own choice, not the client's
	checkClientFiles(route.table, data);

	// The existing entity is only needed by the hook (commonly for ownership
	// checks) — without one, fetching it would be a wasted RPC round trip:
	// db.update() re-reads the current row itself and 404s when it's missing.
	let expected: Record<string, unknown> | undefined;
	if (route.hooks?.beforeUpdate) {
		const existing = (await db.get(route.entity, id)) as
			| Record<string, unknown>
			| undefined;
		// Taken before the hook runs, which may write to the object it is given. `null`
		// and not `undefined`, which a JSON hop (the dev RPC bridge) would drop.
		const { version_field } = route;
		if (version_field) expected = { [version_field]: existing?.[version_field] ?? null };
		const result = await route.hooks.beforeUpdate({
			id,
			data,
			existing: existing as Database.Entity<Database.Table>,
			event,
		});
		if (result && typeof result === 'object') {
			data = result;
		}
	}

	const updated = await db.update(route.entity, id, data, {
		op_id: requestOpId(event),
		...(expected ? { expected } : {}),
	});

	// Committed already, see handleCreate
	if (route.hooks?.afterUpdate) {
		try {
			await route.hooks.afterUpdate({
				data: updated as Database.Entity<Database.Table>,
				event,
			});
		} catch (error) {
			console.error(
				`[@delightstack/database] afterUpdate failed for '${route.entity}'`,
				error,
			);
		}
	}

	return jsonResponse(updated);
}

async function handleDelete(
	db: DatabaseRpc,
	route: DatabaseRouteConfig,
	id: string,
	event: RequestEvent,
): Promise<Response> {
	// The existing entity is only needed by the hook (commonly for ownership
	// checks) — without one, fetching it would be a wasted RPC round trip:
	// db.delete() checks existence itself and 404s when it's missing.
	if (route.hooks?.beforeDelete) {
		const existing = await db.get(route.entity, id);
		await route.hooks.beforeDelete({
			id,
			existing: existing as Database.Entity<Database.Table>,
			event,
		});
	}

	await db.delete(route.entity, id, { op_id: requestOpId(event) });

	// Committed already, see handleCreate
	if (route.hooks?.afterDelete) {
		try {
			await route.hooks.afterDelete({ id, event });
		} catch (error) {
			console.error(
				`[@delightstack/database] afterDelete failed for '${route.entity}'`,
				error,
			);
		}
	}

	return new Response(null, { status: 204 });
}

// ---------------------------------------------------------------------------
// Sync handler
// ---------------------------------------------------------------------------

/**
 * The per-entity result synthesized for a type a `beforeSync` hook denied.
 *
 * It mirrors the minimal shape of the server's own deferred entry (nothing
 * shipped, no cursor advanced) so a client can read it with the same code path
 * — only the flag differs.
 */
function deniedSyncEntity(): SyncEntityResult {
	return {
		config_version: 0,
		deleted: [],
		created: [],
		updated: [],
		start_updated_at: 0,
		end_updated_at: 0,
		first_updated_at: 0,
		last_updated_at: 0,
		total_count: 0,
		denied: true,
	};
}

async function handleSync(
	db: DatabaseRpc,
	event: RequestEvent,
	routes: DatabaseRouteConfig[],
): Promise<Response> {
	if (!db.sync) {
		throw new DelightError({
			message: 'Sync not supported by this database',
			status: 501,
		});
	}

	let query: Record<string, unknown> = {};
	// No body at all asks for everything
	const text = await event.request.text();
	const body = text.trim() ? await readJson(new Response(text)) : {};
	if (body && typeof body === 'object') {
		query = body as Record<string, unknown>;
	}

	// A missing `entity` map means "every configured type", so it must be
	// expanded BEFORE the per-entity gate runs — otherwise a client that simply
	// omits the map would be served every type without a hook ever being asked.
	const requested = query.entity as Record<string, unknown> | undefined;
	const requested_types =
		requested && typeof requested === 'object'
			? Object.keys(requested)
			: routes.map((route) => route.entity);

	const allowed: Record<string, unknown> = {};
	const denied: Record<string, SyncEntityResult> = {};
	for (const entity_type of requested_types) {
		const route = routes.find((candidate) => candidate.entity === entity_type);
		// A type the app never configured is not forwarded — the database would
		// ignore it anyway, and echoing it back invites request-shaped probing
		if (!route) continue;
		if (route.hooks?.beforeSync) {
			try {
				await route.hooks.beforeSync({ event });
			} catch {
				// A throw is the documented "this type does not sync for this
				// request" signal, not a request failure — the rest still syncs
				denied[entity_type] = deniedSyncEntity();
				continue;
			}
		}
		allowed[entity_type] = requested?.[entity_type] ?? {};
	}

	const data = (await db.sync({ ...query, entity: allowed })) as
		| { entity?: Record<string, unknown> }
		| undefined;

	if (data && typeof data === 'object' && Object.keys(denied).length > 0) {
		data.entity = { ...data.entity, ...denied };
	}
	return jsonResponse(data);
}

// ---------------------------------------------------------------------------
// Main handler
// ---------------------------------------------------------------------------

/**
 * Creates a SvelteKit Handle that intercepts requests matching the configured
 * entity routes and performs CRUD operations with lifecycle hooks.
 *
 * Pass your `tables` map and optional per-entity `hooks`. CRUD routes at
 * `/api/${entity}` are generated automatically. `requireAuth: true` (the
 * default) rejects every request without a session, reads included.
 *
 * ```ts
 * const databaseHandle = createDatabaseHandle({
 *   getDatabase: (event) => event.locals.db,
 *   tables,
 *   hooks: {
 *     post: {
 *       beforeCreate: ({ data, event }) => ({ ...data, author_id: event.locals.user!.id }),
 *     },
 *   },
 *   sync: true,
 * });
 * ```
 */
export function createDatabaseHandle<
	Tables extends Record<string, Database.Table> = Record<string, Database.Table>,
>(options: DatabaseHandleOptions<Tables>): Handle {
	const require_auth = options.requireAuth ?? true;

	// Generate routes from the tables map, merging per-entity hooks.
	const routes: DatabaseRouteConfig[] = Object.entries(options.tables).map(
		([entity, table]) => {
			const user_hooks =
				(options.hooks?.[entity as keyof Tables] as
					| DatabaseRouteHooks<Database.Table>
					| undefined) ?? {};
			const hooks: DatabaseRouteHooks<Database.Table> = require_auth
				? { ...withAuthGuards(user_hooks) }
				: user_hooks;
			const version_field: string | undefined = options.version_fields?.[entity];
			const fields: Record<string, unknown> = (table as Database.Table)._;
			if (version_field && version_field !== 'updated_at' && !(version_field in fields)) {
				throw new Error(`version_fields: '${entity}' has no field '${version_field}'`);
			}
			return {
				route: `/api/${entity}`,
				entity,
				table: table as Database.Table,
				hooks,
				version_field,
			};
		},
	);

	// Resolve sync path + hook. Sync defaults ON — the client's local search
	// index depends on it, and a missing endpoint fails silently. Pass
	// `sync: false` to opt out.
	const sync = options.sync ?? true;
	const sync_path = sync
		? typeof sync === 'object'
			? (sync.path ?? '/api/sync')
			: '/api/sync'
		: null;
	const before_sync = typeof sync === 'object' ? sync.beforeSync : undefined;

	return async ({ event, resolve }) => {
		const pathname = event.url.pathname;
		const method = event.request.method;

		// Handle sync route
		if (sync_path && pathname === sync_path && method === 'POST') {
			const db = options.getDatabase(event);
			if (!db) {
				return errorResponse(new DelightError('Database not available'));
			}
			try {
				// The sync endpoint exposes the sparse search data of every entity —
				// it must not be publicly dumpable by default
				if (require_auth) requireSession(event);
				if (before_sync) await before_sync(event);
				return await handleSync(db, event, routes);
			} catch (error) {
				return errorResponse(error);
			}
		}

		const match = matchRoute(pathname, routes);
		if (!match) {
			return resolve(event);
		}

		const { config: route, id } = match;

		// Get the database instance
		const db = options.getDatabase(event);
		if (!db) {
			return errorResponse(new DelightError('Database not available'));
		}

		try {
			// Reads return whole rows (`?sparse=false`), so they are no more public
			// than the sync endpoint. Writes are checked by `withAuthGuards`.
			if (require_auth && method === 'GET') requireSession(event);

			// Collection routes (no ID): GET = list, POST = create
			if (id === undefined) {
				if (method === 'GET') return await handleList(db, route, event);
				if (method === 'POST') return await handleCreate(db, route, event);
				return jsonResponse({ message: 'Method not allowed', status: 405 }, 405);
			}

			// Entity routes (with ID): GET = get, PATCH = update, DELETE = delete
			if (method === 'GET') return await handleGet(db, route, id, event);
			if (method === 'PATCH') return await handleUpdate(db, route, id, event);
			if (method === 'DELETE') return await handleDelete(db, route, id, event);

			return jsonResponse({ message: 'Method not allowed', status: 405 }, 405);
		} catch (error) {
			return errorResponse(error);
		}
	};
}
