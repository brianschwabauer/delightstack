---
'@delightstack/presence': patch
---

`presence.start()` no longer subscribes the `$effect` that calls it to the connection, the page, or the local user's cursor, status and focus. Before, the documented `$effect(() => { presence.start(); return () => presence.destroy(); })` re-ran on every cursor move and reconnect, so each move sent `presence:remove`, `presence:update` and `presence:request` and skipped the cursor throttle.

`presence.destroy()` no longer drops `onReaction` and `onChange` subscriptions. Components that subscribed (such as `<Reactions>` and `fieldPresence`) keep receiving events after the client stops and starts again, and still unsubscribe themselves when they unmount.

Cursor moves stay throttled after the local user signs in or changes their profile. Before, the first identity change made the client re-announce on every later `setCursor`, sending a full update at once for each move instead of at most one per `cursor_throttle_ms`.
