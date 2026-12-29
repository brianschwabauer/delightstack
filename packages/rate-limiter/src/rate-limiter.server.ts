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

/** A token bucket as written to storage */
interface StoredBucket extends TokenBucket {
	/** When the bucket will be full again, under the options in effect when it was written */
	full_at: number;
}

/** Options with every field resolved */
interface BucketOptions {
	max_tokens: number;
	refill_every_seconds: number;
}

/**
 * A bucket is written to storage only when a full refill takes longer than this
 * many seconds. A Durable Object is evicted after about a minute idle, so a
 * bucket that refills completely within that time is full again before an
 * eviction could reset it: storing it would cost a billed write per request
 * and buy nothing.
 */
const PERSIST_MIN_REFILL_SECONDS = 60;

/**
 * The cleanup alarm is never set sooner than this, so a limiter that writes
 * many buckets cleans them up in batches instead of waking for each one.
 */
const MIN_ALARM_DELAY_MS = 60_000;

const STORAGE_PREFIX = 'bucket:';

/** The Durable Object storage key a bucket is persisted under */
function storageKey(key: string) {
	return `${STORAGE_PREFIX}${key}`;
}

/** Whether buckets under these options are written to storage */
function isPersisted({ max_tokens, refill_every_seconds }: BucketOptions) {
	return max_tokens * refill_every_seconds > PERSIST_MIN_REFILL_SECONDS;
}

function assertValidCost(cost: number) {
	// A NaN cost would poison the bucket and a negative one would refill it
	if (!Number.isFinite(cost) || cost < 0) {
		throw new RangeError(`Rate limiter cost must be a non-negative number, got ${cost}`);
	}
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
 * Buckets are kept in memory. A bucket whose full refill takes longer than a minute
 * is also written to Durable Object storage on every change, so it survives eviction
 * and deploys; it is read back the first time its key is used after a cold start, and
 * an alarm deletes stored buckets once they are full again.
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

	/** Working copy of the token buckets; storage holds the persisted ones too */
	private buckets = new Map<string, TokenBucket>();

	/** Keys already read from storage since this instance started, bucket or not */
	private loaded_keys = new Set<string>();

	/** Whether a cleanup alarm is pending; undefined until read after a cold start */
	private alarm_pending: boolean | undefined;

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

	/**
	 * Reads a key's bucket from storage the first time the key is used after a
	 * cold start, if its options are ones that persist. A stored bucket that is
	 * already full again is deleted instead of loaded.
	 */
	private async load(
		key: string,
		options: RateLimiterOptions | undefined,
	): Promise<void> {
		if (this.buckets.has(key) || this.loaded_keys.has(key)) return;
		if (!isPersisted(this.optionsFor(key, options))) return;
		const stored = await this.ctx.storage.get<StoredBucket>(storageKey(key));
		// Another call loaded or created the bucket while this read was pending;
		// its state is newer than this read
		if (this.buckets.has(key) || this.loaded_keys.has(key)) return;
		this.loaded_keys.add(key);
		if (!stored) return;
		if (stored.full_at <= Date.now()) {
			await this.ctx.storage.delete(storageKey(key));
			return;
		}
		this.buckets.set(key, { count: stored.count, last_refill: stored.last_refill });
	}

	/** Returns true if there are at least `cost` tokens available in the bucket for the given key */
	async check(key: string, cost: number, options?: RateLimiterOptions): Promise<boolean> {
		assertValidCost(cost);
		await this.load(key, options);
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
	 * @returns the persisted keys whose buckets were removed, to delete from storage
	 */
	private maybeSweep(now: number): string[] {
		this.ops_since_sweep += 1;
		if (
			this.ops_since_sweep < 1000 &&
			this.buckets.size < 10_000 &&
			this.key_options.size < 10_000 &&
			this.loaded_keys.size < 10_000
		) {
			return [];
		}
		this.ops_since_sweep = 0;
		const swept: string[] = [];
		for (const [key, bucket] of this.buckets) {
			const key_options = this.optionsFor(key, undefined);
			const { max_tokens, refill_every_seconds } = key_options;
			const refills = Math.floor(
				(now - bucket.last_refill) / (refill_every_seconds * 1000),
			);
			if (bucket.count + refills >= max_tokens) {
				this.buckets.delete(key);
				if (isPersisted(key_options)) swept.push(key);
			}
		}
		// A key without a bucket is full; callers that pass options per call
		// get them back on their next call
		for (const key of this.key_options.keys()) {
			if (!this.buckets.has(key)) this.key_options.delete(key);
		}
		// Keys with a bucket count as loaded anyway; the rest are read again
		// (and found empty) if they come back
		this.loaded_keys.clear();
		return swept;
	}

	/**
	 * Takes `cost` tokens from the in-memory bucket. Synchronous, so nothing
	 * can run between reading the bucket and updating it.
	 */
	private take(key: string, cost: number, options: RateLimiterOptions | undefined) {
		// Sweep first, so it cannot drop this key's bucket or options mid-call
		const now = Date.now();
		const swept = this.maybeSweep(now);
		const { max_tokens, refill_every_seconds } = this.optionsFor(key, options);
		let bucket = this.buckets.get(key);

		if (!bucket) {
			if (cost > max_tokens) return { allowed: false, changed: false, swept };
			bucket = { count: max_tokens - cost, last_refill: now };
			this.buckets.set(key, bucket);
			return { allowed: true, changed: true, swept };
		}

		const refill_interval_ms = refill_every_seconds * 1000;
		const refills = Math.floor((now - bucket.last_refill) / refill_interval_ms);
		if (refills > 0) {
			bucket.count = Math.min(bucket.count + refills, max_tokens);
			bucket.last_refill += refills * refill_interval_ms;
		}

		if (bucket.count < cost) return { allowed: false, changed: refills > 0, swept };
		bucket.count -= cost;
		return { allowed: true, changed: refills > 0 || cost > 0, swept };
	}

	/**
	 * Deletes the swept buckets from storage, then writes the key's bucket if it
	 * changed and its options persist, and makes sure a cleanup alarm is pending.
	 * Storage applies them in call order, so a key that was swept and then
	 * recreated by this call ends up stored.
	 */
	private async persist(key: string, changed: boolean, swept: string[]): Promise<void> {
		const writes: Promise<unknown>[] = swept.map((swept_key) =>
			this.ctx.storage.delete(storageKey(swept_key)),
		);
		const bucket = this.buckets.get(key);
		const { max_tokens, refill_every_seconds } = this.optionsFor(key, undefined);
		if (changed && bucket && isPersisted({ max_tokens, refill_every_seconds })) {
			const full_at =
				bucket.last_refill + (max_tokens - bucket.count) * refill_every_seconds * 1000;
			writes.push(
				this.ctx.storage.put<StoredBucket>(storageKey(key), {
					count: bucket.count,
					last_refill: bucket.last_refill,
					full_at,
				}),
				this.armAlarm(full_at),
			);
		}
		await Promise.all(writes);
	}

	/** Sets the cleanup alarm for `full_at` unless one is already pending */
	private async armAlarm(full_at: number): Promise<void> {
		if (this.alarm_pending === undefined) {
			const pending = (await this.ctx.storage.getAlarm()) !== null;
			// A concurrent call may have read it, or set one, in the meantime
			this.alarm_pending ??= pending;
		}
		if (this.alarm_pending) return;
		this.alarm_pending = true;
		await this.ctx.storage.setAlarm(Math.max(full_at, Date.now() + MIN_ALARM_DELAY_MS));
	}

	/**
	 * Deletes every stored bucket that is full again, in memory too, and
	 * re-arms for the earliest one still refilling. This is what removes
	 * buckets for keys that never come back after an eviction.
	 */
	async alarm(): Promise<void> {
		// The alarm that is running no longer counts as pending
		this.alarm_pending = false;
		const now = Date.now();
		let earliest_full_at = Number.POSITIVE_INFINITY;
		let start_after: string | undefined;
		for (;;) {
			const page = await this.ctx.storage.list<StoredBucket>({
				prefix: STORAGE_PREFIX,
				limit: 1000,
				startAfter: start_after,
			});
			const deletes: Promise<boolean>[] = [];
			for (const [storage_key, stored] of page) {
				start_after = storage_key;
				if (stored.full_at > now) {
					earliest_full_at = Math.min(earliest_full_at, stored.full_at);
					continue;
				}
				deletes.push(this.ctx.storage.delete(storage_key));
				const key = storage_key.slice(STORAGE_PREFIX.length);
				const bucket = this.buckets.get(key);
				// A bucket that differs from its stored copy changed without being
				// written (its options no longer persist), so memory is newer
				if (
					bucket &&
					bucket.count === stored.count &&
					bucket.last_refill === stored.last_refill
				) {
					this.buckets.delete(key);
				}
			}
			await Promise.all(deletes);
			if (page.size < 1000) break;
		}
		if (earliest_full_at === Number.POSITIVE_INFINITY) return;
		this.alarm_pending = true;
		await this.ctx.storage.setAlarm(
			Math.max(earliest_full_at, Date.now() + MIN_ALARM_DELAY_MS),
		);
	}

	/**
	 * Consumes `cost` tokens from the bucket for the given key.
	 * @returns true if the tokens were consumed, false if there were not enough tokens
	 */
	async consume(
		key: string,
		cost: number,
		options?: RateLimiterOptions,
	): Promise<boolean> {
		assertValidCost(cost);
		await this.load(key, options);
		const { allowed, changed, swept } = this.take(key, cost, options);
		await this.persist(key, changed, swept);
		return allowed;
	}

	/**
	 * Consumes `cost` tokens if the bucket has them, and returns the outcome
	 * with the bucket's status, in a single call. Use this for login-style
	 * limits: consume before every attempt, so parallel attempts cannot all
	 * pass a `check()` before any of them is counted.
	 */
	async consumeIfAllowed(
		key: string,
		cost = 1,
		options?: RateLimiterOptions,
	): Promise<RateLimiterResult> {
		assertValidCost(cost);
		await this.load(key, options);
		const { allowed, changed, swept } = this.take(key, cost, options);
		const status = this.statusOf(key, undefined);
		await this.persist(key, changed, swept);
		return { allowed, ...status };
	}

	/** Returns the current status of a rate limit bucket */
	async getStatus(key: string, options?: RateLimiterOptions): Promise<RateLimiterStatus> {
		await this.load(key, options);
		return this.statusOf(key, options);
	}

	private statusOf(
		key: string,
		options: RateLimiterOptions | undefined,
	): RateLimiterStatus {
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
	async reset(key: string): Promise<void> {
		this.buckets.delete(key);
		this.loaded_keys.add(key);
		await this.ctx.storage.delete(storageKey(key));
	}
}
