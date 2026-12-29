// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { DelightError } from '@delightstack/utilities';
import { expose, wrap, type RpcEndpoint } from './database.rpc.js';

// The worker RPC over a real MessageChannel: one end plays the worker
// (`expose`), the other the tab (`wrap`).

class Service {
	#flag = true;
	#kept: ((...args: unknown[]) => unknown)[] = [];

	get flag(): boolean {
		return this.#flag;
	}

	async add(a: number, b: number): Promise<number> {
		return a + b;
	}

	async fail(): Promise<never> {
		throw DelightError.transferable({
			message: 'no such row',
			status: 404,
			code: 'gone',
		});
	}

	async hang(): Promise<never> {
		return new Promise<never>(() => {});
	}

	/** Keeps the callback, as a subscription does. */
	async keep(label: string, callback: (value: string) => unknown): Promise<number> {
		this.#kept.push(callback as (...args: unknown[]) => unknown);
		return label.length;
	}

	/** Calls every kept callback and resolves with what each answered. */
	async callKept(value: string): Promise<unknown[]> {
		return Promise.all(this.#kept.map((callback) => callback(value)));
	}

	/** Calls the callback once and lets it go. */
	async callOnce(callback: () => unknown): Promise<unknown> {
		return callback();
	}

	/** The answer of the last {@link callAndHold}, kept without its stand-in. */
	held: Promise<unknown> | undefined;

	/** Calls the callback, keeps the promise of its answer and lets the callback go. */
	async callAndHold(callback: () => unknown): Promise<void> {
		this.held = Promise.resolve(callback());
		this.held.catch(() => {});
	}
}

function exposeGc() {
	setFlagsFromString('--expose-gc');
	return runInNewContext('gc') as () => void;
}

const channels: MessageChannel[] = [];

function connect() {
	const channel = new MessageChannel();
	channels.push(channel);
	const service = new Service();
	expose(service, channel.port1 as unknown as RpcEndpoint);
	const connection = wrap<Service>(channel.port2 as unknown as RpcEndpoint);
	return { channel, service, connection, remote: connection.remote };
}

afterEach(() => {
	for (const channel of channels.splice(0)) {
		channel.port1.close();
		channel.port2.close();
	}
});

describe('worker RPC', () => {
	it('calls a method and resolves with its result', async () => {
		const { remote } = connect();
		await expect(remote.add(2, 3)).resolves.toBe(5);
		// A getter is read with a call.
		await expect(remote.flag()).resolves.toBe(true);
		// Awaiting the remote itself must not call the worker.
		expect(await Promise.resolve(remote)).toBe(remote);
	});

	it('rejects with the thrown DelightError, which decodes on this side', async () => {
		const { remote } = connect();
		const failure = await remote.fail().catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(Error);
		expect(DelightError.fromWorker(failure)).toMatchObject({
			message: 'no such row',
			status: 404,
			code: 'gone',
		});
	});

	it('rejects a call to a method the object does not have', async () => {
		const { connection } = connect();
		const remote = connection.remote as unknown as Record<string, () => Promise<unknown>>;
		// Not on the class, and inherited from `Object.prototype`: neither answers.
		for (const method of ['missing', 'toString', 'constructor']) {
			const failure = await remote[method]().catch((error: unknown) => error);
			expect(DelightError.fromWorker(failure)).toMatchObject({
				status: 400,
				code: 'unknown_method',
			});
		}
	});

	it('invokes a function argument on the caller side, and answers its result', async () => {
		const { remote } = connect();
		const seen: string[] = [];
		await expect(
			remote.keep('abc', (value) => {
				seen.push(value);
				return `got ${value}`;
			}),
		).resolves.toBe(3);
		await expect(remote.callKept('x')).resolves.toEqual(['got x']);
		await expect(remote.callKept('y')).resolves.toEqual(['got y']);
		expect(seen).toEqual(['x', 'y']);
	});

	it('a released function answers its invocations with a rejection', async () => {
		const { remote, channel } = connect();
		await remote.keep('a', () => 'alive');
		await expect(remote.callKept('x')).resolves.toEqual(['alive']);

		// What the worker side sends once it lets go of the stand-in.
		channel.port1.postMessage({ rpc: 'release', callback: 1 });
		const failure = await remote.callKept('x').catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(Error);
		expect((failure as Error).message).toBe('The callback was released');
	});

	it('registers a function passed to many calls once, and drops it after as many releases', async () => {
		const { remote, channel } = connect();
		const sent_ids = new Set<number>();
		channel.port1.addEventListener('message', (event) => {
			const data = event.data as { rpc?: string; callbacks?: [number, number][] };
			if (data.rpc !== 'call') return;
			for (const [, callback] of data.callbacks ?? []) sent_ids.add(callback);
		});
		const callback = () => 'alive';
		for (let index = 0; index < 100; index++) await remote.keep('a', callback);
		// One id for every call: one registered entry, not a hundred.
		expect([...sent_ids]).toEqual([1]);

		// The worker made one stand-in per call; it releases each one.
		for (let index = 0; index < 99; index++) {
			channel.port1.postMessage({ rpc: 'release', callback: 1 });
		}
		await expect(remote.add(0, 0)).resolves.toBe(0);
		// 99 of 100 stand-ins released: the function still answers.
		const kept = (await remote.callKept('x')) as unknown[];
		expect(kept.every((value) => value === 'alive')).toBe(true);

		channel.port1.postMessage({ rpc: 'release', callback: 1 });
		const failure = await remote.callKept('x').catch((error: unknown) => error);
		expect((failure as Error).message).toBe('The callback was released');

		// Passed again after its release, it is registered afresh.
		sent_ids.clear();
		await remote.keep('a', callback);
		expect([...sent_ids]).toEqual([2]);
	});

	it('rejects an unanswered invoke whose stand-in the worker dropped', async () => {
		const gc = exposeGc();
		const { remote, service } = connect();
		// The callback never answers, so the invoke stays pending.
		await remote.callAndHold(() => new Promise(() => {}));
		const held = service.held;
		expect(held).toBeDefined();
		let settled: unknown = 'pending';
		held?.then(
			() => (settled = 'resolved'),
			(error: unknown) => (settled = error),
		);

		for (let attempt = 0; attempt < 20 && settled === 'pending'; attempt++) {
			gc();
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		expect(DelightError.is(settled)).toBe(true);
		expect(settled).toMatchObject({ status: 410, code: 'callback_released' });
	});

	it('tells the caller to release a function once the worker drops its stand-in', async () => {
		const gc = exposeGc();
		const { remote, channel } = connect();
		const released: number[] = [];
		channel.port2.addEventListener('message', (event) => {
			const data = event.data as { rpc?: string; callback?: number };
			if (data.rpc === 'release' && data.callback !== undefined) {
				released.push(data.callback);
			}
		});
		await expect(remote.callOnce(() => 'once')).resolves.toBe('once');

		for (let attempt = 0; attempt < 20 && released.length === 0; attempt++) {
			gc();
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		expect(released).toEqual([1]);
	});

	it('rejects every pending call when the connection closes, and every later one', async () => {
		const { connection, remote } = connect();
		const pending = remote.hang();
		await new Promise((resolve) => setTimeout(resolve, 0));
		connection.close();
		await expect(pending).rejects.toMatchObject({ status: 503, code: 'worker_closed' });
		expect(DelightError.is(await pending.catch((error: unknown) => error))).toBe(true);
		await expect(remote.add(1, 1)).rejects.toMatchObject({ code: 'worker_closed' });
	});
});
