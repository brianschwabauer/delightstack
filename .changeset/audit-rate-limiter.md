---
'@delightstack/rate-limiter': patch
---

Slow limits now survive Durable Object eviction and deploys. Before, an idle eviction (30 to 60 seconds) or a deploy reset every limit, so a limit such as 5 login attempts per 5 minutes gave a fresh 5 attempts after a minute's wait. A bucket whose full refill takes longer than 60 seconds (`max_tokens * refill_every_seconds > 60`, using the options in effect for that key) is now written to the object's storage with the key-value API on every `consume()` or `consumeIfAllowed()` that changes it, and read back the first time its key is used after a cold start. A faster bucket is full again before an idle eviction could reset it, so it stays in memory only and a fast per-request limit costs no storage reads or writes. The storage API works for SQLite-backed and older Durable Object classes, so no migration is needed.

Stored buckets are cleaned up even when their key never comes back. Each one records when it will be full again, and the limiter uses its Durable Object alarm to delete every stored bucket past that time, then arms again for the earliest one still refilling (never sooner than 60 seconds ahead). A stored bucket that is already full when its key is next used is deleted instead of loaded. If your app subclasses `RateLimiterServer` and defines its own `alarm()`, call `super.alarm()` from it.

Calls through a Durable Object stub are unchanged. The methods are now `async`, so code that calls them directly on the class (a subclass, or tests) must await them. Per-call options are still kept in memory only, so keep passing them on every call.
