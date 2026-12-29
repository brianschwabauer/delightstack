import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RateLimiterServer, rateLimitKey } from './rate-limiter.server.js';

vi.mock('cloudflare:workers', () => {
	class DurableObject {
		constructor(
			public ctx: unknown,
			public env: unknown,
		) {}
	}
	return { DurableObject };
});

/**
 * A stand-in for Durable Object storage: a Map of entries, the alarm time, and
 * the name of every storage method called, in order.
 */
function createStorage() {
	const data = new Map<string, unknown>();
	const state = { alarm: null as number | null, calls: [] as string[] };
	const api = {
		get: (key: string) => {
			state.calls.push('get');
			return Promise.resolve(structuredClone(data.get(key)));
		},
		put: (key: string, value: unknown) => {
			state.calls.push('put');
			data.set(key, structuredClone(value));
			return Promise.resolve();
		},
		delete: (key: string) => {
			state.calls.push('delete');
			return Promise.resolve(data.delete(key));
		},
		list: (options: { prefix: string; limit: number; startAfter?: string }) => {
			state.calls.push('list');
			const keys = [...data.keys()]
				.filter((key) => key.startsWith(options.prefix))
				.filter((key) => options.startAfter === undefined || key > options.startAfter)
				.sort()
				.slice(0, options.limit);
			return Promise.resolve(
				new Map(keys.map((key) => [key, structuredClone(data.get(key))])),
			);
		},
		getAlarm: () => {
			state.calls.push('getAlarm');
			return Promise.resolve(state.alarm);
		},
		setAlarm: (time: number) => {
			state.calls.push('setAlarm');
			state.alarm = time;
			return Promise.resolve();
		},
	};
	return { data, state, api };
}

/**
 * A limiter over fake storage. Passing the same storage to a second limiter
 * simulates the object being evicted and started again: memory is fresh,
 * storage and the alarm are kept.
 */
function createLimiter(storage = createStorage()): RateLimiterServer {
	return new RateLimiterServer(
		{ storage: storage.api } as unknown as DurableObjectState,
		{},
	);
}

describe('RateLimiterServer', () => {
	let limiter: RateLimiterServer;

	beforeEach(() => {
		vi.useRealTimers();
		limiter = createLimiter();
	});

	describe('invalid cost', () => {
		it('rejects a negative or non-finite cost instead of refilling or poisoning the bucket', async () => {
			await expect(limiter.consume('key', -5)).rejects.toThrow(RangeError);
			await expect(limiter.consume('key', Number.NaN)).rejects.toThrow(RangeError);
			await expect(limiter.check('key', Number.POSITIVE_INFINITY)).rejects.toThrow(
				RangeError,
			);
			await expect(limiter.consumeIfAllowed('key', -1)).rejects.toThrow(RangeError);
			// The bucket is untouched: the full default budget is still there
			expect(await limiter.check('key', 10)).toBe(true);
		});
	});

	describe('default behavior', () => {
		it('check() returns true for a new key with cost <= max_tokens', async () => {
			expect(await limiter.check('key', 1)).toBe(true);
			expect(await limiter.check('key', 10)).toBe(true);
		});

		it('check() returns false for a new key with cost > max_tokens', async () => {
			expect(await limiter.check('key', 11)).toBe(false);
			expect(await limiter.check('key', 100)).toBe(false);
		});

		it('consume() returns true for a new key with cost <= max_tokens', async () => {
			expect(await limiter.consume('key', 1)).toBe(true);
		});

		it('consume() returns false for a new key with cost > max_tokens', async () => {
			expect(await limiter.consume('key', 11)).toBe(false);
		});

		it('consume() with cost equal to max_tokens depletes the bucket exactly', async () => {
			expect(await limiter.consume('key', 10)).toBe(true);
			expect(await limiter.check('key', 1)).toBe(false);
		});
	});

	describe('token depletion', () => {
		it('consuming all tokens causes check() to return false', async () => {
			for (let i = 0; i < 10; i++) {
				expect(await limiter.consume('key', 1)).toBe(true);
			}
			expect(await limiter.check('key', 1)).toBe(false);
		});

		it('consuming all tokens causes consume() to return false', async () => {
			await limiter.consume('key', 10);
			expect(await limiter.consume('key', 1)).toBe(false);
		});

		it('partial consumption tracks remaining tokens correctly', async () => {
			await limiter.consume('key', 7);
			expect(await limiter.check('key', 3)).toBe(true);
			expect(await limiter.check('key', 4)).toBe(false);
		});
	});

	describe('token refill', () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});

		it('refills one token after refill_every_seconds', async () => {
			await limiter.consume('key', 10);
			expect(await limiter.check('key', 1)).toBe(false);

			vi.advanceTimersByTime(10_000);
			expect(await limiter.check('key', 1)).toBe(true);
			expect(await limiter.check('key', 2)).toBe(false);
		});

		it('refills fully after max_tokens * refill_every_seconds', async () => {
			await limiter.consume('key', 10);

			vi.advanceTimersByTime(100_000);
			expect(await limiter.check('key', 10)).toBe(true);
		});

		it('does not exceed max_tokens after long idle', async () => {
			await limiter.consume('key', 5);

			vi.advanceTimersByTime(1_000_000);
			const status = await limiter.getStatus('key');
			expect(status.remaining).toBe(10);
		});

		it('preserves sub-interval progress toward next refill', async () => {
			await limiter.consume('key', 10);

			// Advance 15 seconds (1.5 refill intervals)
			vi.advanceTimersByTime(15_000);
			// Should have 1 token (not 1.5, floor is used)
			expect(await limiter.consume('key', 1)).toBe(true);
			expect(await limiter.check('key', 1)).toBe(false);

			// Advance 5 more seconds — completes the remaining half-interval
			vi.advanceTimersByTime(5_000);
			expect(await limiter.check('key', 1)).toBe(true);
		});

		it('rapid consume calls do not reset the refill timer', async () => {
			await limiter.consume('key', 9);

			// Rapid consume within the refill window
			vi.advanceTimersByTime(1_000);
			await limiter.consume('key', 0);
			vi.advanceTimersByTime(1_000);
			await limiter.consume('key', 0);

			// At t=10s, 1 token should be refilled regardless of intermediate consume calls
			vi.advanceTimersByTime(8_000);
			expect(await limiter.check('key', 2)).toBe(true);
		});
	});

	describe('setOptions()', () => {
		it('max_tokens limits the bucket capacity', async () => {
			limiter.setOptions({ max_tokens: 5 });
			expect(await limiter.check('key', 5)).toBe(true);
			expect(await limiter.check('key', 6)).toBe(false);
		});

		it('refill_every_seconds changes the refill rate', async () => {
			vi.useFakeTimers();
			limiter.setOptions({ refill_every_seconds: 1 });
			await limiter.consume('key', 10);

			vi.advanceTimersByTime(1_000);
			expect(await limiter.check('key', 1)).toBe(true);
		});

		it('setting only one option does not reset the other', async () => {
			limiter.setOptions({ max_tokens: 5 });
			limiter.setOptions({ refill_every_seconds: 1 });
			// max_tokens should still be 5
			expect(await limiter.check('key', 5)).toBe(true);
			expect(await limiter.check('key', 6)).toBe(false);
		});

		it('calling setOptions({}) changes nothing', async () => {
			limiter.setOptions({});
			expect(await limiter.check('key', 10)).toBe(true);
			expect(await limiter.check('key', 11)).toBe(false);
		});
	});

	describe('getStatus()', () => {
		it('returns full capacity for a new key', async () => {
			const status = await limiter.getStatus('key');
			expect(status).toEqual({
				remaining: 10,
				limit: 10,
				reset_in_ms: 0,
			});
		});

		it('returns correct remaining after consumption', async () => {
			await limiter.consume('key', 3);
			const status = await limiter.getStatus('key');
			expect(status.remaining).toBe(7);
			expect(status.limit).toBe(10);
		});

		it('returns correct reset_in_ms mid-refill', async () => {
			vi.useFakeTimers();
			await limiter.consume('key', 5);

			vi.advanceTimersByTime(3_000);
			const status = await limiter.getStatus('key');
			expect(status.remaining).toBe(5);
			expect(status.reset_in_ms).toBe(7_000);
		});

		it('returns reset_in_ms of 0 when bucket is full', async () => {
			vi.useFakeTimers();
			await limiter.consume('key', 1);

			vi.advanceTimersByTime(10_000);
			const status = await limiter.getStatus('key');
			expect(status.remaining).toBe(10);
			expect(status.reset_in_ms).toBe(0);
		});

		it('reflects custom options', async () => {
			limiter.setOptions({ max_tokens: 20 });
			const status = await limiter.getStatus('key');
			expect(status).toEqual({
				remaining: 20,
				limit: 20,
				reset_in_ms: 0,
			});
		});
	});

	describe('reset()', () => {
		it('restores a depleted bucket to full capacity', async () => {
			await limiter.consume('key', 10);
			expect(await limiter.check('key', 1)).toBe(false);

			await limiter.reset('key');
			expect(await limiter.check('key', 10)).toBe(true);
		});

		it('is a no-op for a non-existent key', async () => {
			await expect(limiter.reset('nonexistent')).resolves.toBeUndefined();
		});
	});

	describe('multiple keys', () => {
		it('keys are independent', async () => {
			await limiter.consume('a', 10);
			expect(await limiter.check('a', 1)).toBe(false);
			expect(await limiter.check('b', 10)).toBe(true);
		});

		it('consuming from one key does not affect another', async () => {
			await limiter.consume('a', 5);
			await limiter.consume('b', 3);
			expect((await limiter.getStatus('a')).remaining).toBe(5);
			expect((await limiter.getStatus('b')).remaining).toBe(7);
		});
	});

	describe('edge cases', () => {
		it('cost of 0 always returns true for check()', async () => {
			expect(await limiter.check('key', 0)).toBe(true);
			await limiter.consume('key', 10);
			expect(await limiter.check('key', 0)).toBe(true);
		});

		it('cost of 0 always returns true for consume()', async () => {
			expect(await limiter.consume('key', 0)).toBe(true);
			await limiter.consume('key', 10);
			expect(await limiter.consume('key', 0)).toBe(true);
		});
	});

	describe('per-call options', () => {
		it('two usage patterns on one instance keep their own limits', async () => {
			const per_ip = { max_tokens: 60, refill_every_seconds: 1 };
			const login = { max_tokens: 5, refill_every_seconds: 300 };

			for (let i = 0; i < 5; i++)
				expect(await limiter.consume('login', 1, login)).toBe(true);
			// The per-IP pattern's options must not raise the login limit
			expect(await limiter.consume('request', 1, per_ip)).toBe(true);
			expect(await limiter.consume('login', 1, login)).toBe(false);
			expect((await limiter.getStatus('request', per_ip)).limit).toBe(60);
			expect((await limiter.getStatus('login', login)).limit).toBe(5);
		});

		it('remembers the options passed for a key', async () => {
			await limiter.consume('key', 1, { max_tokens: 3 });
			expect(await limiter.getStatus('key')).toMatchObject({ remaining: 2, limit: 3 });
			expect(await limiter.check('key', 3)).toBe(false);
			// Other keys keep the instance default
			expect((await limiter.getStatus('other')).limit).toBe(10);
		});

		it('fills omitted fields from the instance default', async () => {
			vi.useFakeTimers();
			limiter.setOptions({ refill_every_seconds: 2 });
			await limiter.consume('key', 3, { max_tokens: 3 });
			vi.advanceTimersByTime(2_000);
			expect(await limiter.getStatus('key')).toMatchObject({ remaining: 1, limit: 3 });
		});

		it('check() and getStatus() accept options for a key never consumed', async () => {
			expect(await limiter.check('key', 15, { max_tokens: 20 })).toBe(true);
			expect((await limiter.getStatus('fresh', { max_tokens: 20 })).remaining).toBe(20);
		});
	});

	describe('consumeIfAllowed()', () => {
		it('consumes and reports the bucket in one call', async () => {
			vi.useFakeTimers();
			const options = { max_tokens: 2, refill_every_seconds: 60 };
			expect(await limiter.consumeIfAllowed('login', 1, options)).toEqual({
				allowed: true,
				remaining: 1,
				limit: 2,
				reset_in_ms: 60_000,
			});
			expect((await limiter.consumeIfAllowed('login', 1, options)).allowed).toBe(true);
			expect(await limiter.consumeIfAllowed('login', 1, options)).toMatchObject({
				allowed: false,
				remaining: 0,
			});
		});

		it('defaults cost to 1 and consumes nothing when refused', async () => {
			await limiter.consume('key', 9);
			expect((await limiter.consumeIfAllowed('key')).remaining).toBe(0);
			expect(await limiter.consumeIfAllowed('key', 2)).toMatchObject({
				allowed: false,
				remaining: 0,
			});
		});
	});

	describe('persistence across eviction', () => {
		it('a new instance over the same storage keeps the count and refill time', async () => {
			vi.useFakeTimers();
			const storage = createStorage();
			const login = { max_tokens: 5, refill_every_seconds: 300 };
			const first = createLimiter(storage);
			const start = Date.now();
			for (let i = 0; i < 5; i++) {
				expect((await first.consumeIfAllowed('login', 1, login)).allowed).toBe(true);
			}
			expect(storage.data.get('bucket:login')).toEqual({
				count: 0,
				last_refill: start,
				full_at: start + 5 * 300_000,
			});

			// Evicted after a minute idle; the attacker comes back to a fresh instance
			vi.advanceTimersByTime(60_000);
			const second = createLimiter(storage);
			expect(await second.getStatus('login', login)).toEqual({
				remaining: 0,
				limit: 5,
				reset_in_ms: 240_000,
			});
			expect(await second.consumeIfAllowed('login', 1, login)).toMatchObject({
				allowed: false,
				remaining: 0,
			});
			expect(await second.check('login', 1, login)).toBe(false);

			// The original refill time carries over: one token at 300 s, not 360 s
			vi.advanceTimersByTime(240_000);
			const third = createLimiter(storage);
			expect(await third.consume('login', 1, login)).toBe(true);
			expect(await third.consume('login', 1, login)).toBe(false);
		});

		it('the sweep deletes the stored entry of a fully refilled bucket', async () => {
			vi.useFakeTimers();
			const storage = createStorage();
			const limiter = createLimiter(storage);
			await limiter.consume('refilled', 10);
			vi.advanceTimersByTime(100_000);
			await limiter.consume('depleted', 10);
			expect(storage.data.has('bucket:refilled')).toBe(true);

			// Enough calls to trigger a sweep
			for (let i = 0; i < 1000; i++) await limiter.consume('other', 0);

			expect(storage.data.has('bucket:refilled')).toBe(false);
			expect(storage.data.get('bucket:depleted')).toMatchObject({ count: 0 });
			expect(await createLimiter(storage).check('depleted', 1)).toBe(false);
		});

		it('reset() deletes the stored bucket', async () => {
			const storage = createStorage();
			const limiter = createLimiter(storage);
			await limiter.consume('key', 10);
			await limiter.reset('key');

			expect(storage.data.size).toBe(0);
			expect(await createLimiter(storage).check('key', 10)).toBe(true);
		});

		it('a stored bucket that is full again is deleted on load, not loaded', async () => {
			vi.useFakeTimers();
			const storage = createStorage();
			const login = { max_tokens: 5, refill_every_seconds: 300 };
			await createLimiter(storage).consume('visitor', 2, login);

			vi.advanceTimersByTime(600_000);
			const second = createLimiter(storage);
			expect(await second.getStatus('visitor', login)).toEqual({
				remaining: 5,
				limit: 5,
				reset_in_ms: 0,
			});
			expect(storage.data.has('bucket:visitor')).toBe(false);
			expect(second['buckets'].has('visitor')).toBe(false);
		});
	});

	describe('cleanup alarm', () => {
		const login = { max_tokens: 5, refill_every_seconds: 300 };

		beforeEach(() => {
			vi.useFakeTimers();
		});

		it('deletes a bucket whose key never comes back after an eviction', async () => {
			const storage = createStorage();
			const first = createLimiter(storage);
			const start = Date.now();
			await first.consume('visitor', 1, login);
			expect(storage.state.alarm).toBe(start + 300_000);
			vi.advanceTimersByTime(100_000);
			await first.consume('attacker', 5, login);
			// An alarm is already pending, so this write leaves it alone
			expect(storage.state.alarm).toBe(start + 300_000);

			// Evicted, and nobody comes back: the alarm wakes a fresh instance
			vi.setSystemTime(start + 300_000);
			await createLimiter(storage).alarm();

			expect(storage.data.has('bucket:visitor')).toBe(false);
			expect(storage.data.has('bucket:attacker')).toBe(true);
			// Re-armed for the bucket still refilling
			expect(storage.state.alarm).toBe(start + 100_000 + 5 * 300_000);
		});

		it('drops deleted buckets from memory and never arms sooner than 60 s ahead', async () => {
			const storage = createStorage();
			const limiter = createLimiter(storage);
			const start = Date.now();
			// Full again in 10 s, but the alarm waits 60 s
			await limiter.consume('quick', 1, { max_tokens: 10, refill_every_seconds: 10 });
			expect(storage.state.alarm).toBe(start + 60_000);

			vi.advanceTimersByTime(55_000);
			await limiter.consume('soon', 1, { max_tokens: 10, refill_every_seconds: 10 });
			vi.setSystemTime(start + 60_000);
			await limiter.alarm();

			expect(storage.data.has('bucket:quick')).toBe(false);
			expect(limiter['buckets'].has('quick')).toBe(false);
			// 'soon' is full at 65 s, but the next alarm is still 60 s out
			expect(storage.data.has('bucket:soon')).toBe(true);
			expect(storage.state.alarm).toBe(start + 120_000);
		});

		it('pages through every stored bucket', async () => {
			const storage = createStorage();
			const now = Date.now();
			for (let i = 0; i < 2500; i++) {
				storage.data.set(`bucket:ip-${i}`, {
					count: 0,
					last_refill: now - 2_000_000,
					full_at: now - 500_000,
				});
			}
			storage.data.set('bucket:live', {
				count: 0,
				last_refill: now,
				full_at: now + 600_000,
			});

			await createLimiter(storage).alarm();

			expect([...storage.data.keys()]).toEqual(['bucket:live']);
			expect(storage.state.calls.filter((call) => call === 'list')).toHaveLength(3);
			expect(storage.state.alarm).toBe(now + 600_000);
		});

		it('leaves no alarm when nothing is left to clean up', async () => {
			const storage = createStorage();
			const start = Date.now();
			await createLimiter(storage).consume('visitor', 1, login);
			vi.setSystemTime(start + 300_000);
			storage.state.alarm = null;
			await createLimiter(storage).alarm();

			expect(storage.data.size).toBe(0);
			expect(storage.state.alarm).toBeNull();
		});
	});

	describe('fast limits', () => {
		it('a bucket that refills within a minute never touches storage', async () => {
			vi.useFakeTimers();
			const storage = createStorage();
			const limiter = createLimiter(storage);
			// 100 requests per 10 s
			const fast = { max_tokens: 100, refill_every_seconds: 0.1 };
			await limiter.consume('idle', 1, fast);
			// Enough calls to run a sweep, which drops the full 'idle' bucket
			for (let i = 0; i < 600; i++) {
				await limiter.consume('api', 1, fast);
				await limiter.consumeIfAllowed('api', 1, fast);
				vi.advanceTimersByTime(50);
			}
			await limiter.check('api', 1, fast);
			await limiter.getStatus('api', fast);
			expect(limiter['buckets'].has('idle')).toBe(false);
			// A cold start reads nothing either
			await createLimiter(storage).consume('api', 1, fast);

			expect(storage.state.calls).toEqual([]);
		});
	});

	describe('sustained rate', () => {
		it('max_tokens 100 with refill_every_seconds 0.6 sustains 100 calls per minute', async () => {
			vi.useFakeTimers();
			const options = { max_tokens: 100, refill_every_seconds: 0.6 };
			let allowed = 0;
			// One call every 600ms for ten minutes, after an initial burst
			for (let i = 0; i < 100; i++) await limiter.consume('api', 1, options);
			for (let i = 0; i < 1000; i++) {
				vi.advanceTimersByTime(600);
				if (await limiter.consume('api', 1, options)) allowed += 1;
			}
			expect(allowed).toBe(1000);
		});
	});
});

describe('rateLimitKey()', () => {
	it('returns IPv4 addresses unchanged', () => {
		expect(rateLimitKey('203.0.113.7')).toBe('203.0.113.7');
	});

	it('reduces IPv6 addresses to their /64 prefix', () => {
		expect(rateLimitKey('2001:db8:abcd:12:1:2:3:4')).toBe('2001:db8:abcd:12::/64');
		expect(rateLimitKey('2001:0DB8:ABCD:0012:ffff:0:0:1')).toBe('2001:db8:abcd:12::/64');
	});

	it('gives every address in one /64 the same key', () => {
		expect(rateLimitKey('2001:db8:1:2::1')).toBe(
			rateLimitKey('2001:db8:1:2:dead:beef:0:9'),
		);
		expect(rateLimitKey('2001:db8:1:2::1')).not.toBe(rateLimitKey('2001:db8:1:3::1'));
	});

	it('expands :: compression', () => {
		expect(rateLimitKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
		expect(rateLimitKey('::1')).toBe('0:0:0:0::/64');
		expect(rateLimitKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
	});

	it('treats IPv4-mapped IPv6 as the IPv4 address', () => {
		expect(rateLimitKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
	});

	it('returns unparseable input unchanged', () => {
		expect(rateLimitKey('unknown')).toBe('unknown');
		expect(rateLimitKey('1::2::3')).toBe('1::2::3');
	});
});
