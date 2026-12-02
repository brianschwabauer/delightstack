import { DurableObject } from 'cloudflare:workers';

/** Configuration options for the rate limiter */
export interface RateLimiterOptions {
	/** The maximum number of tokens the bucket can hold */
	max_tokens?: number;
	/** How often one token is added to the bucket, in seconds */
	refill_every_seconds?: number;
}

/** Status of a rate limit bucket */
export interface RateLimiterStatus {
	/** Number of tokens currently available */
	remaining: number;
	/** Maximum tokens (bucket capacity) */
	limit: number;
	/** Milliseconds until the next token is added (0 if bucket is full) */
	reset_in_ms: number;
}

/** Result of `consumeIfAllowed()`: whether the tokens were consumed, and the bucket afterwards */
export interface RateLimiterResult extends RateLimiterStatus {
	/** True if the tokens were consumed; false if there were not enough (nothing was consumed) */
	allowed: boolean;
}

/** Internal representation of a token bucket */
interface TokenBucket {
	count: number;
	last_refill: number;
}

/** Options with every field resolved */
interface BucketOptions {
	max_tokens: number;
	refill_every_seconds: number;
}

/**
 * The rate-limit key for a client IP address. IPv6 addresses are reduced to
 * their /64 prefix, since a single client is usually handed a whole /64 and
 * can rotate through it freely. IPv4 addresses (including IPv4-mapped IPv6,
 * `::ffff:1.2.3.4`) are returned as the plain IPv4 address. Anything that
 * does not parse as IPv6 is returned unchanged.
 *
 * @example
 * rateLimitKey('203.0.113.7'); // '203.0.113.7'
 * rateLimitKey('2001:db8:abcd:12:1:2:3:4'); // '2001:db8:abcd:12::/64'
 */
export function rateLimitKey(ip: string): string {
	const address = ip.trim();
	if (!address.includes(':')) return address;

	// Drop a zone index (fe80::1%eth0)
	const unzoned = address.split('%')[0].toLowerCase();

	const mapped = unzoned.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
	if (mapped) return mapped[1];

	const halves = unzoned.split('::');
	if (halves.length > 2) return address;
	const parseGroups = (part: string) => (part ? part.split(':') : []);
	const head = parseGroups(halves[0]);
	const tail = halves.length === 2 ? parseGroups(halves[1]) : [];

	// A trailing dotted IPv4 part takes the place of the last two groups
	const last = tail.length ? tail[tail.length - 1] : head[head.length - 1];
	const embedded_ipv4 = last?.includes('.') ? 1 : 0;
	const group_count = head.length + tail.length + embedded_ipv4;

	let groups: string[];
	if (halves.length === 2) {
		if (group_count > 7) return address;
		groups = [...head, ...Array<string>(8 - group_count).fill('0'), ...tail];
	} else {
		if (group_count !== 8) return address;
		groups = head;
	}

	const prefix = groups.slice(0, 4);
	if (!prefix.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return address;
	return `${prefix.map((group) => parseInt(group, 16).toString(16)).join(':')}::/64`;
}

/**
 * A Durable Object that implements a rate limiter using a 'token bucket' algorithm.
 * A bucket is filled at a constant rate and can hold a maximum number of tokens.
 * Each request consumes a token (cost), and requests are rejected if the bucket is empty.
 * State is held in-memory only — when the Durable Object is evicted, all buckets reset.
 *
 * Options can be passed per call (and are then remembered for that key), so
 * different usage patterns can share one instance without overwriting each
 * other. `setOptions()` sets the default for keys that never received any.
 *
 * @example
 * const limiter = env.LIMITER.get(env.LIMITER.idFromName(`login:${rateLimitKey(ip)}`));
 * const options = { max_tokens: 5, refill_every_seconds: 60 };
 *
 * const { allowed, reset_in_ms } = await limiter.consumeIfAllowed('login', 1, options);
 * const is_allowed = await limiter.check('login', 1, options);
 * const status = await limiter.getStatus('login', options);
 */
export class RateLimiterServer extends DurableObject {
	/** The maximum number of tokens in the bucket before it is full */
	private max_tokens = 10;

	/** The rate at which the bucket refills (adds one token every X seconds) */
	private refill_every_seconds = 10;

	/** In-memory storage for token buckets (intentionally not persisted) */
	private buckets = new Map<string, TokenBucket>();

	/** Options last passed for each key (keys without an entry use the instance default) */
	private key_options = new Map<string, BucketOptions>();

	/**
	 * Sets the default options for keys that are never given options per call.
	 * Only the provided fields are updated.
	 */
	setOptions(options: RateLimiterOptions): void {
		if (options.max_tokens !== undefined) {
			this.max_tokens = options.max_tokens;
		}
		if (options.refill_every_seconds !== undefined) {
			this.refill_every_seconds = options.refill_every_seconds;
		}
	}

	/**
	 * The options for a key: the ones passed with this call (remembered for the
	 * key, omitted fields falling back to the instance default), else the ones
	 * remembered for the key, else the instance default.
	 */
	private optionsFor(
		key: string,
		options: RateLimiterOptions | undefined,
	): BucketOptions {
		if (options) {
			const resolved = {
				max_tokens: options.max_tokens ?? this.max_tokens,
				refill_every_seconds: options.refill_every_seconds ?? this.refill_every_seconds,
			};
			this.key_options.set(key, resolved);
			return resolved;
		}
		return (
			this.key_options.get(key) ?? {
				max_tokens: this.max_tokens,
				refill_every_seconds: this.refill_every_seconds,
			}
		);
	}

	/** Returns true if there are at least `cost` tokens available in the bucket for the given key */
	check(key: string, cost: number, options?: RateLimiterOptions): boolean {
		// A NaN cost would poison the bucket and a negative one would refill it
		if (!Number.isFinite(cost) || cost < 0)
			throw new RangeError(
				`Rate limiter cost must be a non-negative number, got ${cost}`,
			);
		const { max_tokens, refill_every_seconds } = this.optionsFor(key, options);
		const bucket = this.buckets.get(key);
		if (!bucket) return cost <= max_tokens;
		const now = Date.now();
		const refill_interval_ms = refill_every_seconds * 1000;
		const refills = Math.max(
			0,
			Math.floor((now - bucket.last_refill) / refill_interval_ms),
		);
		const current_count = Math.min(bucket.count + refills, max_tokens);
		return current_count >= cost;
	}

	/** Calls since the last sweep of fully-refilled buckets */
	private ops_since_sweep = 0;

	/**
	 * Occasionally evicts buckets that have fully refilled — a full bucket is
	 * indistinguishable from no bucket, so this bounds memory on long-lived
	 * Durable Objects that see many unique keys (e.g. rotating IPs).
	 */
	private maybeSweep(now: number) {
		this.ops_since_sweep += 1;
		if (
			this.ops_since_sweep < 1000 &&
			this.buckets.size < 10_000 &&
			this.key_options.size < 10_000
		) {
			return;
		}
		this.ops_since_sweep = 0;
		for (const [key, bucket] of this.buckets) {
			const { max_tokens, refill_every_seconds } = this.optionsFor(key, undefined);
			const refills = Math.floor(
				(now - bucket.last_refill) / (refill_every_seconds * 1000),
			);
			if (bucket.count + refills >= max_tokens) this.buckets.delete(key);
		}
		// A key without a bucket is full; callers that pass options per call
		// get them back on their next call
		for (const key of this.key_options.keys()) {
			if (!this.buckets.has(key)) this.key_options.delete(key);
		}
	}

	/**
	 * Consumes `cost` tokens from the bucket for the given key.
	 * @returns true if the tokens were consumed, false if there were not enough tokens
	 */
	consume(key: string, cost: number, options?: RateLimiterOptions): boolean {
		// A NaN cost would poison the bucket and a negative one would refill it
		if (!Number.isFinite(cost) || cost < 0)
			throw new RangeError(
				`Rate limiter cost must be a non-negative number, got ${cost}`,
			);
		// Sweep first, so it cannot drop this key's bucket or options mid-call
		const now = Date.now();
		this.maybeSweep(now);
		const { max_tokens, refill_every_seconds } = this.optionsFor(key, options);
		let bucket = this.buckets.get(key);

		if (!bucket) {
			if (cost > max_tokens) return false;
			bucket = { count: max_tokens - cost, last_refill: now };
			this.buckets.set(key, bucket);
			return true;
		}

		const refill_interval_ms = refill_every_seconds * 1000;
		const refills = Math.floor((now - bucket.last_refill) / refill_interval_ms);
		if (refills > 0) {
			bucket.count = Math.min(bucket.count + refills, max_tokens);
			bucket.last_refill += refills * refill_interval_ms;
		}

		if (bucket.count < cost) return false;
		bucket.count -= cost;
		return true;
	}

	/**
	 * Consumes `cost` tokens if the bucket has them, and returns the outcome
	 * with the bucket's status, in a single call. Use this for login-style
	 * limits: consume before every attempt, so parallel attempts cannot all
	 * pass a `check()` before any of them is counted.
	 */
	consumeIfAllowed(
		key: string,
		cost = 1,
		options?: RateLimiterOptions,
	): RateLimiterResult {
		const allowed = this.consume(key, cost, options);
		return { allowed, ...this.getStatus(key) };
	}

	/** Returns the current status of a rate limit bucket */
	getStatus(key: string, options?: RateLimiterOptions): RateLimiterStatus {
		const { max_tokens, refill_every_seconds } = this.optionsFor(key, options);
		const bucket = this.buckets.get(key);
		const now = Date.now();

		if (!bucket) {
			return { remaining: max_tokens, limit: max_tokens, reset_in_ms: 0 };
		}

		const refill_interval_ms = refill_every_seconds * 1000;
		const refills = Math.max(
			0,
			Math.floor((now - bucket.last_refill) / refill_interval_ms),
		);
		const current_count = Math.min(bucket.count + refills, max_tokens);
		const ms_since_last_refill = now - bucket.last_refill - refills * refill_interval_ms;
		const reset_in_ms =
			current_count >= max_tokens ? 0 : refill_interval_ms - ms_since_last_refill;

		return { remaining: current_count, limit: max_tokens, reset_in_ms };
	}

	/** Resets a rate limit bucket, restoring it to full capacity on next access */
	reset(key: string): void {
		this.buckets.delete(key);
	}
}
