/**
 * destroy() against the real runtime: it wipes everything, tells the caller it
 * worked, and leaves an instance that starts over from nothing.
 */

import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import type { TestDatabase } from './worker.js';

const newStub = () => env.DB.get(env.DB.idFromName(`destroy-${crypto.randomUUID()}`));
const seed = (db: TestDatabase) =>
	void db.create('deal', {
		address: '1 Main Street',
		city: 'Wichita',
		state: 'KS',
		postal_code: '67202',
		kind: 'purchase',
		status: 'active',
	});

it('resolves for the caller, and the next call starts from an empty database', async () => {
	const stub = newStub();
	await runInDurableObject(stub, seed);
	expect(await stub.exec('SELECT id FROM deal')).toHaveLength(1);

	await stub.destroy();
	// The wiped instance is restarted a moment after the reply.
	await new Promise((resolve) => setTimeout(resolve, 250));
	const id = env.DB.idFromString(stub.id.toString());
	expect(await env.DB.get(id).exec('SELECT id FROM deal')).toHaveLength(0);
});

it("wipes a database that has set an alarm, which leaves a table of Cloudflare's own", async () => {
	const stub = newStub();
	await runInDurableObject(stub, async (db: TestDatabase, state) => {
		seed(db);
		await state.storage.setAlarm(Date.now() + 60 * 60 * 1000);
	});
	await stub.destroy();
	await new Promise((resolve) => setTimeout(resolve, 250));
	const id = env.DB.idFromString(stub.id.toString());
	expect(await env.DB.get(id).exec('SELECT id FROM deal')).toHaveLength(0);
});
