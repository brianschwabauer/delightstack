# @delightstack/rate-limiter

Token bucket rate limiter for Cloudflare Workers, implemented as a Durable Object with zero runtime dependencies. Configure limits per key (IP address, user ID, API key, etc.) and let the single-instance guarantee handle concurrency for you.

## Features

- **Token bucket algorithm** -- A bucket fills at a constant rate and holds a maximum number of tokens. Each request consumes tokens, and requests are rejected when the bucket is empty.
- **Key-based tracking** -- Each Durable Object instance manages multiple independent buckets by key, so you can rate limit different actions (login, API calls, uploads) separately within the same limiter.
- **Native DO RPC** -- All methods are called directly via Durable Object RPC. No fetch handlers, no serialization boilerplate.
- **Status for response headers** -- `getStatus()` returns `remaining`, `limit`, and `reset_in_ms`, ready to populate `X-RateLimit-*` headers.
- **In-memory only** -- Bucket state is intentionally not persisted. When the Durable Object is evicted from memory, all limits reset. This is appropriate for rate limiting because transient state is acceptable -- a brief reset after eviction is far better than the complexity and latency of durable storage.
- **Zero dependencies** -- Only imports `cloudflare:workers`. No external packages.

## Architecture

```
  ┌─────────────────────────────────────────────────────────────────┐
  │                     Your Cloudflare Worker                      │
  │                                                                 │
  │  const id = env.LIMITER.idFromName(ip_address);                 │
  │  const limiter = env.LIMITER.get(id);                           │
  │  const allowed = await limiter.consume('api', 1);               │
  │                            │                                    │
  └────────────────────────────┼────────────────────────────────────┘
                               │ DO RPC (direct method call)
                               ▼
  ┌─────────────────────────────────────────────────────────────────┐
  │               RateLimiterServer (Durable Object)                │
  │                                                                 │
  │  ┌─────────────────────────────────────────────────────┐        │
  │  │              In-Memory Bucket Map                   │        │
  │  │                                                     │        │
  │  │  "api"     → { count: 7, last_refill: 1708300000 }  │        │
  │  │  "login"   → { count: 0, last_refill: 1708300050 }  │        │
  │  │  "upload"  → { count: 3, last_refill: 1708300020 }  │        │
  │  └─────────────────────────────────────────────────────┘        │
  │                                                                 │
  │  consumeIfAllowed()  consume()  check()  getStatus()  reset()   │
  └─────────────────────────────────────────────────────────────────┘
```

**One instance per identity.** You choose the Durable Object ID via `idFromName()`. Use an IP address for per-IP limiting, a user ID for per-user limiting, or a fixed string like `"global"` for a global rate limit. Cloudflare guarantees a single instance per ID, so there are no race conditions between concurrent requests.

**Multiple buckets per instance.** Within each DO instance, the `key` parameter (e.g. `"login"`, `"api"`, `"upload"`) indexes into separate token buckets. This lets you enforce different limits for different actions without creating separate DO instances.

## Quickstart

### 1. Re-export the Durable Object

In your Worker entry point, re-export the class so Cloudflare can instantiate it:

```typescript
export { RateLimiterServer } from '@delightstack/rate-limiter';
```

### 2. Add to `wrangler.toml`

```toml
[[durable_objects.bindings]]
name = "LIMITER"
class_name = "RateLimiterServer"

[[migrations]]
tag = "v1"
new_classes = ["RateLimiterServer"]
```

### 3. Use in your Worker

```typescript
import { rateLimitKey } from '@delightstack/rate-limiter';

export default {
	async fetch(request: Request, env: Env) {
		const ip = rateLimitKey(request.headers.get('CF-Connecting-IP') || 'unknown');
		const limiter = env.LIMITER.get(env.LIMITER.idFromName(`api:${ip}`));

		// 10 requests per minute: a burst of 10, then one token every 6 seconds
		const result = await limiter.consumeIfAllowed('api', 1, {
			max_tokens: 10,
			refill_every_seconds: 6,
		});
		if (!result.allowed) {
			return new Response('Too Many Requests', {
				status: 429,
				headers: {
					'Retry-After': String(Math.ceil(result.reset_in_ms / 1000)),
					'X-RateLimit-Limit': String(result.limit),
					'X-RateLimit-Remaining': String(result.remaining),
				},
			});
		}

		return new Response('OK');
	},
};
```

## How the Token Bucket Works

```
Time ──────────────────────────────────────────────────────────►

max_tokens = 5, refill_every_seconds = 10

Bucket:  [■ ■ ■ ■ ■]  5/5 tokens (full)
              │
         consume('api', 2)
              │
         [■ ■ ■ · ·]  3/5 tokens
              │
         consume('api', 1)
              │
         [■ ■ · · ·]  2/5 tokens
              │
         ── 10 seconds pass ──
              │
         [■ ■ ■ · ·]  3/5 tokens (+1 refilled)
              │
         ── 20 seconds pass ──
              │
         [■ ■ ■ ■ ■]  5/5 tokens (capped at max)
              │
         consume('api', 6)  → false (cost exceeds capacity)
```

Tokens refill one at a time at a fixed interval. The refill is calculated lazily on each `check()` or `consume()` call rather than using timers, so there is no background overhead. Sub-interval progress is preserved -- if 15 seconds pass with a 10-second interval, one token is added and the remaining 5 seconds count toward the next token.

`max_tokens` is the burst size; `refill_every_seconds` sets the sustained rate. To allow N requests per minute over time, use `refill_every_seconds: 60 / N` (fractions are fine): `{ max_tokens: 100, refill_every_seconds: 0.6 }` sustains 100 per minute.

## API Reference

### Options

```typescript
interface RateLimiterOptions {
	/** Maximum tokens the bucket can hold (default: 10) */
	max_tokens?: number;
	/** Seconds between each token refill (default: 10) */
	refill_every_seconds?: number;
}
```

`consumeIfAllowed()`, `consume()`, `check()` and `getStatus()` take the options as their last argument. Options passed for a key are remembered for that key; omitted fields fall back to the instance default. Pass the same options on every call for a key -- that way two usage patterns that reach the same Durable Object never change each other's limits.

### `setOptions(options: RateLimiterOptions): void`

Sets the instance default, used for keys that never receive options per call. Only the provided fields are updated. It is per instance and in memory, so if two parts of your app share a Durable Object name, pass options per call instead.

```typescript
await limiter.setOptions({ max_tokens: 100, refill_every_seconds: 0.6 });
```

### `consumeIfAllowed(key: string, cost = 1, options?: RateLimiterOptions): RateLimiterResult`

Consumes `cost` tokens if the bucket has them, and returns the outcome together with the bucket's status in one RPC. Nothing is consumed when `allowed` is `false`. Use this for login-style limits: because the check and the consume happen in one call, parallel attempts cannot all pass a check before any of them is counted.

```typescript
interface RateLimiterResult extends RateLimiterStatus {
	allowed: boolean;
}
```

```typescript
const result = await limiter.consumeIfAllowed('login', 1, { max_tokens: 5, refill_every_seconds: 60 });
if (!result.allowed) {
	return new Response('Too many login attempts', {
		status: 429,
		headers: { 'Retry-After': String(Math.ceil(result.reset_in_ms / 1000)) },
	});
}
```

### `check(key: string, cost: number, options?: RateLimiterOptions): boolean`

Returns `true` if the bucket has at least `cost` tokens available. Does **not** consume any tokens. Use this when you want to inspect the limit without affecting it. A `check()` followed by a separate `consume()` is two RPCs, and other requests can run in between; use `consumeIfAllowed()` to enforce a limit.

```typescript
const can_proceed = await limiter.check('export', 1, options);
```

### `consume(key: string, cost: number, options?: RateLimiterOptions): boolean`

Attempts to consume `cost` tokens from the bucket. Returns `true` if the tokens were consumed, `false` if there were not enough tokens (no tokens are consumed on failure).

```typescript
const allowed = await limiter.consume('api', 1, options);
if (!allowed) {
	return new Response('Too Many Requests', { status: 429 });
}
```

### `getStatus(key: string, options?: RateLimiterOptions): RateLimiterStatus`

Returns the current state of a bucket. Useful for populating rate-limit response headers.

```typescript
interface RateLimiterStatus {
	/** Tokens currently available */
	remaining: number;
	/** Maximum tokens (bucket capacity) */
	limit: number;
	/** Milliseconds until the next token is added (0 if full) */
	reset_in_ms: number;
}
```

```typescript
const status = await limiter.getStatus('api', options);
response.headers.set('X-RateLimit-Limit', String(status.limit));
response.headers.set('X-RateLimit-Remaining', String(status.remaining));
response.headers.set('X-RateLimit-Reset', String(Math.ceil(status.reset_in_ms / 1000)));
```

### `reset(key: string): void`

Clears a bucket, restoring it to full capacity on the next access. Useful for unlocking a user after a password reset or admin action.

```typescript
await limiter.reset('login');
```

### `rateLimitKey(ip: string): string`

Turns a client IP into a rate-limit identity. IPv6 addresses become their /64 prefix, since one client usually controls a whole /64 and could otherwise rotate addresses to get fresh buckets. IPv4 addresses (and IPv4-mapped IPv6) are returned as the plain IPv4 address.

```typescript
import { rateLimitKey } from '@delightstack/rate-limiter';

rateLimitKey('203.0.113.7'); // '203.0.113.7'
rateLimitKey('2001:db8:abcd:12:1:2:3:4'); // '2001:db8:abcd:12::/64'
```

## Usage Patterns

### Per-IP rate limiting

```typescript
const ip = rateLimitKey(request.headers.get('CF-Connecting-IP') || 'unknown');
const limiter = env.LIMITER.get(env.LIMITER.idFromName(`request:${ip}`));

// Bursts of 60, one more token every second
const { allowed } = await limiter.consumeIfAllowed('request', 1, {
	max_tokens: 60,
	refill_every_seconds: 1,
});
```

### Per-user with separate limits per action

```typescript
const limiter = env.LIMITER.get(env.LIMITER.idFromName(`user:${user.id}`));

// Different keys for different actions, each with its own options
await limiter.consumeIfAllowed('api', 1, { max_tokens: 100, refill_every_seconds: 0.6 }); // 100 API calls/minute
await limiter.consumeIfAllowed('upload', 1, { max_tokens: 10, refill_every_seconds: 6 }); // 10 uploads/minute
```

### Login brute-force protection

Count every attempt before checking the password, in one call. A separate `check()` and `consume()` would let a burst of parallel attempts all pass the check before any of them was counted.

```typescript
const ip = rateLimitKey(request.headers.get('CF-Connecting-IP') || 'unknown');
// Its own Durable Object name, so no other limit can change these options
const limiter = env.LIMITER.get(env.LIMITER.idFromName(`login:${ip}`));

const result = await limiter.consumeIfAllowed('login', 1, {
	max_tokens: 5,
	refill_every_seconds: 300,
});
if (!result.allowed) {
	return new Response('Too many login attempts. Try again later.', {
		status: 429,
		headers: { 'Retry-After': String(Math.ceil(result.reset_in_ms / 1000)) },
	});
}

const success = await authenticate(email, password);
```

### Weighted costs

```typescript
// Different operations cost different amounts of tokens
const options = { max_tokens: 100, refill_every_seconds: 0.6 };
await limiter.consumeIfAllowed('api', 1, options); // Read: 1 token
await limiter.consumeIfAllowed('api', 5, options); // Write: 5 tokens
await limiter.consumeIfAllowed('api', 10, options); // Bulk operation: 10 tokens
```

## Design Decisions

### Why in-memory only (no persistence)

Rate limiting is inherently temporal. Persisting bucket state to SQLite would add write latency on every request and create unnecessary I/O for data that is meant to expire. When a Durable Object is evicted (typically after 30-60 seconds of inactivity), all limits reset. This is acceptable because:

- If traffic stops long enough for eviction, the user has effectively waited out their rate limit anyway.
- Cold-start penalty is negligible (~1-2ms for DO instantiation).
- The simplicity of in-memory state eliminates an entire class of bugs around stale/corrupt persisted counters.

### Why token bucket (not sliding window or fixed window)

Token bucket allows bursts up to the bucket capacity while maintaining a long-term average rate. A fixed window has the "boundary problem" where a user can make 2x the limit at the boundary between two windows. A sliding window log is more precise but requires storing every request timestamp. Token bucket strikes the best balance of accuracy, simplicity, and memory efficiency -- each bucket is just two numbers (count + timestamp).

### Why lazy refill calculation (not timers)

Tokens are not refilled in real-time. Instead, on each `check()` or `consume()` call, the elapsed time since `last_refill` is used to calculate how many tokens should have been added. This is mathematically equivalent to real-time refilling but avoids background timers, alarm scheduling, or periodic wake-ups. The DO can sleep freely and compute the correct state on demand.

### Why one DO per identity (not one global DO)

Using `idFromName(ip_address)` creates one DO instance per IP. A single global DO would serialize all rate-limit checks across all users, creating a bottleneck. Per-identity DOs distribute load across Cloudflare's network and run close to the user's region for lower latency.

## Exports

| Export               | Description                                        |
| -------------------- | -------------------------------------------------- |
| `RateLimiterServer`  | Durable Object class -- re-export from your app    |
| `rateLimitKey`       | Client IP to rate-limit key (IPv6 /64 prefix)      |
| `RateLimiterOptions` | Bucket options (per call, or `setOptions()`)       |
| `RateLimiterStatus`  | Type for `getStatus()` return value                |
| `RateLimiterResult`  | Type for `consumeIfAllowed()` return value         |

## Project Structure

```
packages/rate-limiter/
  package.json
  tsconfig.json
  vite.config.ts
  src/
    index.ts                        # Barrel export
    rate-limiter.server.ts          # RateLimiterServer class
    rate-limiter.server.test.ts     # Tests
```
