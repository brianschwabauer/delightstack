// @vitest-environment node
import { describe, it, expect, expectTypeOf } from 'vitest';
import { Database } from '../schema/schema.js';
import type { DatabaseClient, SearchResult } from './database.client.svelte.js';
import type {
	DatabaseServer,
	DatabaseStub,
	ScopedDatabase,
} from '../server/db.server.js';

// ── Type-level tests ─────────────────────────────────────────────────────────
// These assert how `db.list(...)` types its documents: the sparse projection by
// default, full entities when the query literal carries `sparse: false`.
// The assertions are checked by the compiler (`pnpm typecheck` runs tsgo over
// src/**/*.ts), not by the runner — the inference cases need call expressions
// against a `declare`d client, so they live in functions that are never
// invoked. Breaking a narrowing fails `typecheck`, not `vitest`.

const TEMPLATE = Database.table('template', (schema) => ({
	name: schema.string().searchable(),
	// Not searchable: absent from the sparse projection, present on the entity.
	field_schema: schema.object({ version: schema.number() }),
	use_count: schema.number(),
}));

type Templates = { template: typeof TEMPLATE };
type Sparse = Database.SearchEntity<typeof TEMPLATE>;
type Full = Database.Entity<typeof TEMPLATE>;

declare const db: DatabaseClient<Templates>;

// ── Field tiers ──────────────────────────────────────────────────────────────

const NOTE = Database.table('note', (schema) => ({
	title: schema.string().searchable(),
	// Indexed on the server, never on the wire.
	body: schema.string().searchable().serverOnly(),
	// The mirror tier: on the wire, never indexed.
	rendered: schema.string().carried(),
}));

type NoteSparse = Database.SearchEntity<typeof NOTE>;
type NoteFull = Database.Entity<typeof NOTE>;

/**
 * A `serverOnly()` field is absent from the synced document's type.
 *
 * This is the reason the tier has a type marker rather than a runtime flag: the
 * value can never arrive over the wire, so offering it on the client's document
 * type would be autocomplete for something that is always missing.
 */
function assertServerOnlyIsNotInTheSparseDocument() {
	expectTypeOf<NoteSparse['title']>().toEqualTypeOf<string | undefined>();
	expectTypeOf<NoteSparse['rendered']>().toEqualTypeOf<string | undefined>();
	// Typed absent, not merely missing: reading it gets `undefined`, so using it
	// as a string is a compile error rather than a silent `any`.
	expectTypeOf<NoteSparse['body']>().toEqualTypeOf<undefined>();
	// Held back from the wire, not from the database — a full read still has it.
	expectTypeOf<NoteFull['body']>().toEqualTypeOf<string>();
}

/** No query, or a query without `sparse: false`, keeps the sparse projection. */
function assertSparseByDefault() {
	expectTypeOf(db.list('template').items).toEqualTypeOf<Sparse[]>();
	expectTypeOf(db.list('template', { term: 'a' }).items).toEqualTypeOf<Sparse[]>();
	expectTypeOf(db.list('template', { sparse: true }).items).toEqualTypeOf<Sparse[]>();
	expectTypeOf(db.list('template').hits[0].document).toEqualTypeOf<Sparse>();
}

/** A literal `sparse: false` narrows to the full entity. */
function assertObjectLiteralNarrows() {
	const handle = db.list('template', { term: 'a', sparse: false });
	expectTypeOf(handle.items).toEqualTypeOf<Full[]>();
	expectTypeOf(handle.hits[0].document).toEqualTypeOf<Full>();
	// The non-searchable fields the narrowing exists for.
	expectTypeOf(handle.items[0].use_count).toEqualTypeOf<number>();
	expectTypeOf(handle.items[0].field_schema.version).toEqualTypeOf<number>();
}

/** `as const` and the function form narrow the same way. */
function assertConstAndFunctionFormNarrow() {
	expectTypeOf(db.list('template', { sparse: false } as const).items).toEqualTypeOf<
		Full[]
	>();
	expectTypeOf(
		db.list('template', () => ({ term: 'a', sparse: false })).items,
	).toEqualTypeOf<Full[]>();
}

/** A query without a literal type widens `sparse` to `boolean` — stays sparse. */
function assertWidenedQueryStaysSparse() {
	const query: Database.SearchQuery<typeof TEMPLATE> = { sparse: false };
	expectTypeOf(db.list('template', query).items).toEqualTypeOf<Sparse[]>();
	const dynamic = { sparse: Math.random() > 0.5 };
	expectTypeOf(db.list('template', dynamic).items).toEqualTypeOf<Sparse[]>();
}

/** `load()` resolves with the same document shape the handle exposes. */
async function assertLoadMatchesHandle() {
	expectTypeOf(db.list('template').load()).resolves.toEqualTypeOf<
		SearchResult<typeof TEMPLATE>
	>();
	expectTypeOf(db.list('template', { sparse: false }).load()).resolves.toEqualTypeOf<
		SearchResult<typeof TEMPLATE, Full>
	>();
	// Existing consumer annotations (the one-generic form) still compile.
	const result: SearchResult<typeof TEMPLATE> = await db.list('template').load();
	expectTypeOf(result.items).toEqualTypeOf<Sparse[]>();
}

// The one-generic form still means "sparse documents", so explicit
// `SearchResult<T>` annotations keep their old meaning.
expectTypeOf<SearchResult<typeof TEMPLATE>>().toEqualTypeOf<
	SearchResult<typeof TEMPLATE, Sparse>
>();

// The server-facing result type narrows on the same literal (it already did —
// `Database.SearchQueryResults` keys off `Query['sparse']`).
expectTypeOf<
	Database.SearchQueryResults<typeof TEMPLATE>['hits'][number]['document']
>().toEqualTypeOf<Sparse>();
expectTypeOf<
	Database.SearchQueryResults<
		typeof TEMPLATE,
		{ sparse: false }
	>['hits'][number]['document']
>().toEqualTypeOf<Full>();

// ── Write inputs ─────────────────────────────────────────────────────────────

const ARTICLE = Database.table('article', (schema) => ({
	title: schema.string().searchable(),
	status: schema.enum(['draft', 'live']).default('draft'),
	views: schema.number().default(0),
	subtitle: schema.string().optional(),
	slug: schema.string().readonly(),
	seo: schema.object({ title: schema.string(), noindex: schema.boolean() }),
}));

declare const articles: DatabaseClient<{ article: typeof ARTICLE }>;

/** `create` takes the entity minus what the server fills in. */
function assertCreateInput() {
	// Defaulted and optional fields may be left out.
	void articles.create('article', {
		title: 't',
		slug: 's',
		seo: { title: 't', noindex: false },
	});
	// …and may still be given.
	void articles.create('article', {
		title: 't',
		slug: 's',
		seo: { title: 't', noindex: false },
		status: 'live',
		views: 3,
		subtitle: 'sub',
	});
	// Required fields without a default stay required.
	// @ts-expect-error — `title` is missing
	void articles.create('article', { slug: 's', seo: { title: 't', noindex: false } });
	// Server-managed fields are not input.
	void articles.create('article', {
		title: 't',
		slug: 's',
		seo: { title: 't', noindex: false },
		// @ts-expect-error — `created_at` is set by the server
		created_at: 1,
	});
}

declare const stub: DatabaseStub<{ article: typeof ARTICLE }>;
declare const scoped_db: ScopedDatabase<{ article: typeof ARTICLE }>;

/** The server's stub and scoped handle take the same create input as the client. */
function assertServerCreateInput() {
	void stub.create('article', {
		title: 't',
		slug: 's',
		seo: { title: 't', noindex: false },
	});
	scoped_db.create('article', {
		title: 't',
		slug: 's',
		seo: { title: 't', noindex: false },
	});
	// @ts-expect-error — `title` is missing
	void stub.create('article', { slug: 's', seo: { title: 't', noindex: false } });
	// @ts-expect-error — `title` is missing
	scoped_db.create('article', { slug: 's', seo: { title: 't', noindex: false } });
}

/** `update` takes a deep partial of the writable fields only. */
function assertUpdatePatch() {
	void articles.update('article', 'a1', { title: 'renamed' });
	// Nested objects may be partial: the server deep-merges the patch.
	void articles.update('article', 'a1', { seo: { noindex: true } });
	// @ts-expect-error — `id` is not patchable
	void articles.update('article', 'a1', { id: 'other' });
	// @ts-expect-error — `updated_at` is set by the server
	void articles.update('article', 'a1', { updated_at: 1 });
	// @ts-expect-error — `slug` is readonly
	void articles.update('article', 'a1', { slug: 'changed' });
	// @ts-expect-error — wrong value type, however deep
	void articles.update('article', 'a1', { seo: { noindex: 'yes' } });
	// A table whose fields are erased to `Database.Table` still takes patches.
	void erased.update('image', 'i1', { caption: 'c', person_ids: ['p1'] });
	// @ts-expect-error — `id` is still not patchable
	void erased.update('image', 'i1', { id: 'other' });
}

declare const erased: DatabaseClient<{ image: Database.Table }>;

/** A table typed only as `Database.Table` still has readable documents. */
function assertErasedTableDocumentsAreReadable() {
	const doc = erased.list('image', { limit: 1 }).items[0];
	const person_ids = doc.person_ids as string[];
	const taken: unknown[] = [doc.taken_at];
	const times = taken.filter((ms): ms is number => typeof ms === 'number');
	const field: unknown = doc.anything;
	// @ts-expect-error - nothing is known about the field, so it must be checked first
	const wrong: string = doc.caption;
	const created: number = doc.created_at;
	const keyed: { id?: unknown } = doc;
	return [person_ids, times, field, wrong, created, keyed];
}

/**
 * A server with its own tables fits where any database server is asked for,
 * which is how `imageProcessing(this)` and `aiProcessing(this)` take one.
 */
function assertServerFitsAnyDatabaseServer(
	server: DatabaseServer<{ template: typeof TEMPLATE; note: typeof NOTE }>,
) {
	const any_server: DatabaseServer<Record<string, Database.Table>> = server;
	return any_server;
}

describe('DatabaseServer assignability', () => {
	it('is asserted at compile time', () => {
		expect(assertServerFitsAnyDatabaseServer).toBeTypeOf('function');
	});
});

describe('db.create / db.update input typing', () => {
	it('is asserted at compile time', () => {
		expect([assertCreateInput, assertServerCreateInput, assertUpdatePatch]).toHaveLength(
			3,
		);
	});
});

describe('db.list document typing', () => {
	it('is asserted at compile time', () => {
		expect([
			assertSparseByDefault,
			assertObjectLiteralNarrows,
			assertConstAndFunctionFormNarrow,
			assertWidenedQueryStaysSparse,
			assertLoadMatchesHandle,
			assertServerOnlyIsNotInTheSparseDocument,
			assertErasedTableDocumentsAreReadable,
		]).toHaveLength(7);
	});
});
