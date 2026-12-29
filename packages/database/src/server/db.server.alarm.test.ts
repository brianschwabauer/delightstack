// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseServer } from './db.server.js';
import { Database } from '../schema/schema.js';
import { createDurableObjectState } from '../search/__tests__/sqlite_harness.js';

// After workerd abandons a crash-looping alarm, `getAlarm()` keeps returning its
// stale past time although nothing will fire. Every scheduler must treat that as
// "no alarm" and arm again; a guard that skips "an alarm is already due" would
// leave the work stranded forever.

vi.mock('cloudflare:workers', () => ({
	DurableObject: class {
		constructor(
			public ctx: unknown,
			public env: unknown,
		) {}
	},
}));

const listing = Database.table('listing', (s) => ({
	id: s.primaryKey(),
	title: s.string().searchable(),
	tags: s.array(s.string()).searchable().optional(),
}));
const TABLES = { listing };

/** The private schedulers, reached past their visibility */
interface Schedulers {
	scheduleChangeLogAlarm(delay_ms?: number): Promise<void>;
	scheduleOpLogAlarm(delay_ms?: number): Promise<void>;
	armEmbedAlarm(at: number): void;
}

const open_states: ReturnType<typeof createDurableObjectState>[] = [];
afterEach(() => {
	while (open_states.length) open_states.pop()?.close();
});

/** A state whose alarm reads as an abandoned one, recording every `setAlarm` */
function abandonedAlarmState() {
	const state = createDurableObjectState();
	open_states.push(state);
	const storage = state.ctx.storage;
	const set_alarm = storage.setAlarm;
	const set_calls: number[] = [];
	let stale = true;
	storage.getAlarm = () =>
		Promise.resolve(stale ? Date.now() - 60_000 : (state.alarm() ?? null));
	storage.setAlarm = (time: number) => {
		set_calls.push(time);
		stale = false;
		return set_alarm(time);
	};
	const makeStale = () => {
		stale = true;
		set_calls.length = 0;
	};
	return { state, set_calls, makeStale };
}

function boot(
	state: ReturnType<typeof createDurableObjectState>,
	Server: typeof DatabaseServer = DatabaseServer,
) {
	return new Server(TABLES as never, () => undefined, state.ctx as never, {} as never);
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('alarm schedulers after an abandoned alarm', () => {
	it('scheduleChangeLogAlarm re-arms', async () => {
		const { state, set_calls, makeStale } = abandonedAlarmState();
		const server = boot(state) as unknown as Schedulers;
		await flush();
		makeStale();
		const before = Date.now();
		await server.scheduleChangeLogAlarm(5_000);
		expect(set_calls).toHaveLength(1);
		expect(set_calls[0]).toBeGreaterThanOrEqual(before + 5_000);
	});

	it('scheduleOpLogAlarm re-arms', async () => {
		const { state, set_calls, makeStale } = abandonedAlarmState();
		const server = boot(state) as unknown as Schedulers;
		await flush();
		makeStale();
		const before = Date.now();
		await server.scheduleOpLogAlarm(5_000);
		expect(set_calls).toHaveLength(1);
		expect(set_calls[0]).toBeGreaterThanOrEqual(before + 5_000);
	});

	it('the sweeps still leave a real future alarm that fires sooner alone', async () => {
		const { state, set_calls } = abandonedAlarmState();
		const server = boot(state) as unknown as Schedulers;
		await flush();
		const soon = Date.now() + 1_000;
		await state.ctx.storage.setAlarm(soon);
		set_calls.length = 0;
		await server.scheduleChangeLogAlarm(5_000);
		await server.scheduleOpLogAlarm(5_000);
		expect(set_calls).toEqual([]);
		expect(state.alarm()).toBe(soon);
	});

	it('armEmbedAlarm re-arms', async () => {
		const { state, set_calls, makeStale } = abandonedAlarmState();
		const server = boot(state) as unknown as Schedulers;
		await flush();
		makeStale();
		const at = Date.now() + 5_000;
		server.armEmbedAlarm(at);
		await flush();
		expect(set_calls).toEqual([at]);
	});

	it('the change-capture drain re-arms when it leaves rows for the alarm', async () => {
		const { state, set_calls, makeStale } = abandonedAlarmState();
		const server = boot(state);
		await flush();
		makeStale();
		// More raw writes than one automatic drain takes (10 batches of 200)
		server.exec(
			`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2100)
			INSERT INTO listing (id, title, json, created_at, updated_at)
			SELECT 'raw_' || i, 'Listing ' || i, '{}', 1, 1 FROM n`,
		);
		await flush();
		expect(server.schemaReport().pending_changes).toBeGreaterThan(0);
		expect(set_calls.length).toBeGreaterThan(0);
		expect(state.alarm()).toBeLessThanOrEqual(Date.now());
	});

	it('the JSON column move re-arms when it leaves rows for the alarm', async () => {
		const { state, set_calls, makeStale } = abandonedAlarmState();
		const first = boot(state) as unknown as DatabaseServer<typeof TABLES>;
		first.create('listing', { title: 'Farmhouse', tags: ['acreage'] });
		await flush();
		// Put the row back the way the previous layout stored it
		state.db.exec(
			`UPDATE listing SET "json" = json_set(IFNULL("json", '{}'), '$.tags', json(tags)),
				tags = NULL, _w = 1 - _w`,
		);
		const saved = state.db.prepare(`SELECT json FROM state WHERE id = 'main'`).get() as {
			json: string;
		};
		const parsed = JSON.parse(saved.json) as { json_columns_moved?: unknown };
		delete parsed.json_columns_moved;
		state.db
			.prepare(`UPDATE state SET json = ? WHERE id = 'main'`)
			.run(JSON.stringify(parsed));
		makeStale();

		// A wake that leaves every slice to the alarm
		class Deferred extends DatabaseServer<Record<string, Database.Table>> {
			protected override searchRebuildInConstructor() {
				return false;
			}
		}
		const server = boot(state, Deferred as never) as unknown as DatabaseServer<
			typeof TABLES
		>;
		await flush();
		expect(server.schemaReport().json_columns_pending).toEqual(['listing']);
		expect(set_calls.length).toBeGreaterThan(0);
		expect(state.alarm()).toBeLessThanOrEqual(Date.now());
	});
});

describe('armAlarm', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	const article = Database.table(
		'article',
		(s) => ({
			id: s.primaryKey(),
			title: s.string().searchable(),
		}),
		{ history: true },
	);

	/** A wake that leaves the whole search rebuild to the alarm */
	class Deferred extends DatabaseServer<Record<string, Database.Table>> {
		protected override searchRebuildInConstructor() {
			return false;
		}
	}

	for (const start of ['null', 'stale'] as const) {
		it(`a pending search rebuild keeps "now" over the +24 h history sweep (alarm starts ${start})`, async () => {
			const state = createDurableObjectState();
			open_states.push(state);
			const storage = state.ctx.storage;
			const get_alarm = storage.getAlarm;
			let stale = start === 'stale';
			storage.getAlarm = () =>
				stale ? ((stale = false), Promise.resolve(Date.now() - 60_000)) : get_alarm();
			vi.useFakeTimers({ toFake: ['Date'] });
			const now = Date.now();
			new Deferred(
				{ article } as never,
				() => undefined,
				state.ctx as never,
				{} as never,
			);
			await flush();
			expect(state.alarm()).toBe(now);
		});
	}

	for (const order of ['later', 'earlier'] as const) {
		it(`two calls in the same tick, the ${order} target first: the earlier one wins`, async () => {
			const state = createDurableObjectState();
			open_states.push(state);
			const server = boot(state);
			await flush();
			state.ctx.storage.deleteAlarm();
			vi.useFakeTimers({ toFake: ['Date'] });
			const now = Date.now();
			const targets = [now + 60_000, now + 1_000];
			if (order === 'earlier') targets.reverse();
			await Promise.all(targets.map((at) => server.armAlarm(at)));
			expect(state.alarm()).toBe(now + 1_000);
		});
	}

	it('never moves a pending alarm later', async () => {
		const state = createDurableObjectState();
		open_states.push(state);
		const server = boot(state);
		await flush();
		vi.useFakeTimers({ toFake: ['Date'] });
		const soon = Date.now() + 1_000;
		await server.armAlarm(soon);
		await server.armAlarm(soon + 60_000);
		expect(state.alarm()).toBe(soon);
	});

	// The harness keeps reporting a past alarm time, as workerd does, so a "now"
	// reads back as at-or-before `Date.now()` on the very next call.
	it('a "now" this instance armed is not taken for an abandoned alarm', async () => {
		const state = createDurableObjectState();
		open_states.push(state);
		const server = boot(state);
		await flush();
		vi.useFakeTimers({ toFake: ['Date'] });
		const now = Date.now();
		await server.armAlarm(now);
		await server.armAlarm(now + 10_000);
		expect(state.alarm()).toBe(now);
	});

	it('once the alarm has fired, a later target can be armed again', async () => {
		const state = createDurableObjectState();
		open_states.push(state);
		const server = boot(state);
		await flush();
		vi.useFakeTimers({ toFake: ['Date'] });
		const now = Date.now();
		await server.armAlarm(now);
		await server.alarm();
		await server.armAlarm(now + 10_000);
		expect(state.alarm()).toBe(now + 10_000);
	});

	it('a fresh instance over the stale time an earlier instance left still re-arms', async () => {
		const state = createDurableObjectState();
		open_states.push(state);
		vi.useFakeTimers({ toFake: ['Date'] });
		const first = boot(state);
		await flush();
		const abandoned_at = Date.now();
		await first.armAlarm(abandoned_at);
		// The alarm is abandoned and the instance goes away with it
		vi.setSystemTime(abandoned_at + 60_000);
		const fresh = boot(state);
		await flush();
		const at = Date.now() + 10_000;
		await fresh.armAlarm(at);
		expect(state.alarm()).toBe(at);
	});
});
