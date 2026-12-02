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

function createLimiter(): RateLimiterServer {
	return new RateLimiterServer({} as DurableObjectState, {});
}

describe('RateLimiterServer', () => {
	let limiter: RateLimiterServer;

	beforeEach(() => {
		vi.useRealTimers();
		limiter = createLimiter();
	});

	describe('invalid cost', () => {
		it('rejects a negative or non-finite cost instead of refilling or poisoning the bucket', () => {
			expect(() => limiter.consume('key', -5)).toThrow(RangeError);
			expect(() => limiter.consume('key', Number.NaN)).toThrow(RangeError);
			expect(() => limiter.check('key', Number.POSITIVE_INFINITY)).toThrow(RangeError);
			expect(() => limiter.consumeIfAllowed('key', -1)).toThrow(RangeError);
			// The bucket is untouched: the full default budget is still there
			expect(limiter.check('key', 10)).toBe(true);
		});
	});

	describe('default behavior', () => {
		it('check() returns true for a new key with cost <= max_tokens', () => {
			expect(limiter.check('key', 1)).toBe(true);
			expect(limiter.check('key', 10)).toBe(true);
		});

		it('check() returns false for a new key with cost > max_tokens', () => {
			expect(limiter.check('key', 11)).toBe(false);
			expect(limiter.check('key', 100)).toBe(false);
		});

		it('consume() returns true for a new key with cost <= max_tokens', () => {
			expect(limiter.consume('key', 1)).toBe(true);
		});

		it('consume() returns false for a new key with cost > max_tokens', () => {
			expect(limiter.consume('key', 11)).toBe(false);
		});

		it('consume() with cost equal to max_tokens depletes the bucket exactly', () => {
			expect(limiter.consume('key', 10)).toBe(true);
			expect(limiter.check('key', 1)).toBe(false);
		});
	});

	describe('token depletion', () => {
		it('consuming all tokens causes check() to return false', () => {
			for (let i = 0; i < 10; i++) {
				expect(limiter.consume('key', 1)).toBe(true);
			}
			expect(limiter.check('key', 1)).toBe(false);
		});

		it('consuming all tokens causes consume() to return false', () => {
			limiter.consume('key', 10);
			expect(limiter.consume('key', 1)).toBe(false);
		});

		it('partial consumption tracks remaining tokens correctly', () => {
			limiter.consume('key', 7);
			expect(limiter.check('key', 3)).toBe(true);
			expect(limiter.check('key', 4)).toBe(false);
		});
	});

	describe('token refill', () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});

		it('refills one token after refill_every_seconds', () => {
			limiter.consume('key', 10);
			expect(limiter.check('key', 1)).toBe(false);

			vi.advanceTimersByTime(10_000);
			expect(limiter.check('key', 1)).toBe(true);
			expect(limiter.check('key', 2)).toBe(false);
		});

		it('refills fully after max_tokens * refill_every_seconds', () => {
			limiter.consume('key', 10);

			vi.advanceTimersByTime(100_000);
			expect(limiter.check('key', 10)).toBe(true);
		});

		it('does not exceed max_tokens after long idle', () => {
			limiter.consume('key', 5);

			vi.advanceTimersByTime(1_000_000);
			const status = limiter.getStatus('key');
			expect(status.remaining).toBe(10);
		});

		it('preserves sub-interval progress toward next refill', () => {
			limiter.consume('key', 10);

			// Advance 15 seconds (1.5 refill intervals)
			vi.advanceTimersByTime(15_000);
			// Should have 1 token (not 1.5, floor is used)
			expect(limiter.consume('key', 1)).toBe(true);
			expect(limiter.check('key', 1)).toBe(false);

			// Advance 5 more seconds — completes the remaining half-interval
			vi.advanceTimersByTime(5_000);
			expect(limiter.check('key', 1)).toBe(true);
		});

		it('rapid consume calls do not reset the refill timer', () => {
			limiter.consume('key', 9);

			// Rapid consume within the refill window
			vi.advanceTimersByTime(1_000);
			limiter.consume('key', 0);
			vi.advanceTimersByTime(1_000);
			limiter.consume('key', 0);

			// At t=10s, 1 token should be refilled regardless of intermediate consume calls
			vi.advanceTimersByTime(8_000);
			expect(limiter.check('key', 2)).toBe(true);
		});
	});

	describe('setOptions()', () => {
		it('max_tokens limits the bucket capacity', () => {
			limiter.setOptions({ max_tokens: 5 });
			expect(limiter.check('key', 5)).toBe(true);
			expect(limiter.check('key', 6)).toBe(false);
		});

		it('refill_every_seconds changes the refill rate', () => {
			vi.useFakeTimers();
			limiter.setOptions({ refill_every_seconds: 1 });
			limiter.consume('key', 10);

			vi.advanceTimersByTime(1_000);
			expect(limiter.check('key', 1)).toBe(true);
		});

		it('setting only one option does not reset the other', () => {
			limiter.setOptions({ max_tokens: 5 });
			limiter.setOptions({ refill_every_seconds: 1 });
			// max_tokens should still be 5
			expect(limiter.check('key', 5)).toBe(true);
			expect(limiter.check('key', 6)).toBe(false);
		});

		it('calling setOptions({}) changes nothing', () => {
			limiter.setOptions({});
			expect(limiter.check('key', 10)).toBe(true);
			expect(limiter.check('key', 11)).toBe(false);
		});
	});

	describe('getStatus()', () => {
		it('returns full capacity for a new key', () => {
			const status = limiter.getStatus('key');
			expect(status).toEqual({
				remaining: 10,
				limit: 10,
				reset_in_ms: 0,
			});
		});

		it('returns correct remaining after consumption', () => {
			limiter.consume('key', 3);
			const status = limiter.getStatus('key');
			expect(status.remaining).toBe(7);
			expect(status.limit).toBe(10);
		});

		it('returns correct reset_in_ms mid-refill', () => {
			vi.useFakeTimers();
			limiter.consume('key', 5);

			vi.advanceTimersByTime(3_000);
			const status = limiter.getStatus('key');
			expect(status.remaining).toBe(5);
			expect(status.reset_in_ms).toBe(7_000);
		});

		it('returns reset_in_ms of 0 when bucket is full', () => {
			vi.useFakeTimers();
			limiter.consume('key', 1);

			vi.advanceTimersByTime(10_000);
			const status = limiter.getStatus('key');
			expect(status.remaining).toBe(10);
			expect(status.reset_in_ms).toBe(0);
		});

		it('reflects custom options', () => {
			limiter.setOptions({ max_tokens: 20 });
			const status = limiter.getStatus('key');
			expect(status).toEqual({
				remaining: 20,
				limit: 20,
				reset_in_ms: 0,
			});
		});
	});

	describe('reset()', () => {
		it('restores a depleted bucket to full capacity', () => {
			limiter.consume('key', 10);
			expect(limiter.check('key', 1)).toBe(false);

			limiter.reset('key');
			expect(limiter.check('key', 10)).toBe(true);
		});

		it('is a no-op for a non-existent key', () => {
			expect(() => limiter.reset('nonexistent')).not.toThrow();
		});
	});

	describe('multiple keys', () => {
		it('keys are independent', () => {
			limiter.consume('a', 10);
			expect(limiter.check('a', 1)).toBe(false);
			expect(limiter.check('b', 10)).toBe(true);
		});

		it('consuming from one key does not affect another', () => {
			limiter.consume('a', 5);
			limiter.consume('b', 3);
			expect(limiter.getStatus('a').remaining).toBe(5);
			expect(limiter.getStatus('b').remaining).toBe(7);
		});
	});

	describe('edge cases', () => {
		it('cost of 0 always returns true for check()', () => {
			expect(limiter.check('key', 0)).toBe(true);
			limiter.consume('key', 10);
			expect(limiter.check('key', 0)).toBe(true);
		});

		it('cost of 0 always returns true for consume()', () => {
			expect(limiter.consume('key', 0)).toBe(true);
			limiter.consume('key', 10);
			expect(limiter.consume('key', 0)).toBe(true);
		});
	});

	describe('per-call options', () => {
		it('two usage patterns on one instance keep their own limits', () => {
			const per_ip = { max_tokens: 60, refill_every_seconds: 1 };
			const login = { max_tokens: 5, refill_every_seconds: 300 };

			for (let i = 0; i < 5; i++) expect(limiter.consume('login', 1, login)).toBe(true);
			// The per-IP pattern's options must not raise the login limit
			expect(limiter.consume('request', 1, per_ip)).toBe(true);
			expect(limiter.consume('login', 1, login)).toBe(false);
			expect(limiter.getStatus('request', per_ip).limit).toBe(60);
			expect(limiter.getStatus('login', login).limit).toBe(5);
		});

		it('remembers the options passed for a key', () => {
			limiter.consume('key', 1, { max_tokens: 3 });
			expect(limiter.getStatus('key')).toMatchObject({ remaining: 2, limit: 3 });
			expect(limiter.check('key', 3)).toBe(false);
			// Other keys keep the instance default
			expect(limiter.getStatus('other').limit).toBe(10);
		});

		it('fills omitted fields from the instance default', () => {
			vi.useFakeTimers();
			limiter.setOptions({ refill_every_seconds: 2 });
			limiter.consume('key', 3, { max_tokens: 3 });
			vi.advanceTimersByTime(2_000);
			expect(limiter.getStatus('key')).toMatchObject({ remaining: 1, limit: 3 });
		});

		it('check() and getStatus() accept options for a key never consumed', () => {
			expect(limiter.check('key', 15, { max_tokens: 20 })).toBe(true);
			expect(limiter.getStatus('fresh', { max_tokens: 20 }).remaining).toBe(20);
		});
	});

	describe('consumeIfAllowed()', () => {
		it('consumes and reports the bucket in one call', () => {
			vi.useFakeTimers();
			const options = { max_tokens: 2, refill_every_seconds: 60 };
			expect(limiter.consumeIfAllowed('login', 1, options)).toEqual({
				allowed: true,
				remaining: 1,
				limit: 2,
				reset_in_ms: 60_000,
			});
			expect(limiter.consumeIfAllowed('login', 1, options).allowed).toBe(true);
			expect(limiter.consumeIfAllowed('login', 1, options)).toMatchObject({
				allowed: false,
				remaining: 0,
			});
		});

		it('defaults cost to 1 and consumes nothing when refused', () => {
			limiter.consume('key', 9);
			expect(limiter.consumeIfAllowed('key').remaining).toBe(0);
			expect(limiter.consumeIfAllowed('key', 2)).toMatchObject({
				allowed: false,
				remaining: 0,
			});
		});
	});

	describe('sustained rate', () => {
		it('max_tokens 100 with refill_every_seconds 0.6 sustains 100 calls per minute', () => {
			vi.useFakeTimers();
			const options = { max_tokens: 100, refill_every_seconds: 0.6 };
			let allowed = 0;
			// One call every 600ms for ten minutes, after an initial burst
			for (let i = 0; i < 100; i++) limiter.consume('api', 1, options);
			for (let i = 0; i < 1000; i++) {
				vi.advanceTimersByTime(600);
				if (limiter.consume('api', 1, options)) allowed += 1;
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
