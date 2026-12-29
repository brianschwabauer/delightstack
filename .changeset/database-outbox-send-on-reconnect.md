---
"@delightstack/database": patch
---

Offline edits now go out as soon as the device is back online. Before, the outbox kept waiting out the backoff it had built up while offline (up to 30 seconds), so a change made offline could sit unsent, and `sync_state` read `'offline'`, for several seconds after the connection returned. Now coming back online sends the queue at once. This works even when the shared worker misses the browser's `online` event, because each tab passes its own on. The retry count is kept, so if that first try fails the queue backs off from where it was. The 30-second tick, returning to the foreground and `db.drainOutbox()` still respect the backoff, and mutations the server rejected stay failed.
