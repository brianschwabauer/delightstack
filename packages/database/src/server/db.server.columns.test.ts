// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseServer } from './db.server.js';
import { Database } from '../schema/schema.js';
import { createDurableObjectState } from '../search/__tests__/sqlite_harness.js';

// A generated-column migration that can't run (here: the live table carries enough
// undeclared columns that the search columns would pass the 100-column cap) must not
// throw out of the constructor, which would fail every request to the tenant.

vi.mock('cloudflare:workers', () => ({
	DurableObject: class {
		constructor(
			public ctx: unknown,
			public env: unknown,
		) {}
	},
}));

const V1 = {
	listing: Database.table('listing', (s) => ({
		id: s.primaryKey(),
		title: s.string(),
		address: s.object({ c0: s.string(), c1: s.string(), c2: s.string() }).optional(),
	})),
};
const V2 = {
	listing: Database.table('listing', (s) => ({
		id: s.primaryKey(),
		title: s.string(),
		address: s
			.object({
				c0: s.string().searchable(),
				c1: s.string().searchable(),
				c2: s.string().searchable(),
			})
			.optional(),
	})),
};

const open_states: ReturnType<typeof createDurableObjectState>[] = [];
afterEach(() => {
	while (open_states.length) open_states.pop()?.close();
	vi.restoreAllMocks();
});

function boot(state: ReturnType<typeof createDurableObjectState>, tables: object) {
	return new DatabaseServer(
		tables as never,
		() => undefined,
		state.ctx as never,
		{} as never,
	) as unknown as DatabaseServer<typeof V2>;
}

function columns(state: ReturnType<typeof createDurableObjectState>) {
	return (
		state.db.prepare(`PRAGMA table_xinfo("listing")`).all() as { name: string }[]
	).map((row) => row.name);
}

describe('generated search columns that cannot be migrated', () => {
	it('the Durable Object still constructs, serves requests and reports the failure', () => {
		const state = createDurableObjectState();
		open_states.push(state);
		boot(state, V1).create('listing', { title: 'Farmhouse' });
		// id, title, address, created_at, updated_at, json, _w + 92 = 99 columns
		for (let i = 0; i < 92; i++) {
			state.db.exec(`ALTER TABLE listing ADD COLUMN "legacy_${i}" TEXT`);
		}
		// A search column from an older expression: stale, so this wake would drop it
		state.db.exec(
			`ALTER TABLE listing ADD COLUMN "sv$address__c0" GENERATED ALWAYS AS (json_extract("json", '$.old')) VIRTUAL`,
		);
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});

		const server = boot(state, V2);

		expect(log).toHaveBeenCalledWith(
			expect.stringContaining('Search columns on listing could not be migrated'),
		);
		expect(server.list('listing', {} as never).count).toBe(1);
		const failed = server
			.schemaReport()
			.drift.find((entry) => entry.kind === 'search_columns_failed');
		expect(failed).toMatchObject({ table: 'listing' });
		expect(failed?.live).toMatch(/would need 102 columns/);
		// The budget is checked before the stale column is dropped
		expect(columns(state)).toContain('sv$address__c0');
	});
});
