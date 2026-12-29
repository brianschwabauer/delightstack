---
'@delightstack/websocket': major
---

`createWebsocketHandle()` now passes the authorization result to `getWebsocket(event, session_meta)`, and the Durable Object should be picked from `session_meta.room`. The README's custom-auth example used to authorize one room and route by `?room=`, which let any signed-in user join any room by editing the URL. If your `getWebsocket` reads the room from the request, change it to `session_meta.room`. Routing by `locals.org_id` with the default authorization is equivalent and keeps working.

`createWebsocketHandle()` refuses with 403 a WebSocket upgrade whose `Origin` header is neither on the request's own host nor listed in the new `allowed_origins` option. A handshake carries cookies but is not covered by SvelteKit's CSRF check, so another site could open an authenticated socket. An upgrade with no `Origin` is allowed. If your app opens sockets from another origin (a sibling subdomain, say), list it in `allowed_origins`.

Switching rooms with the documented `$effect(() => { ws.connect(room); return () => ws.disconnect(); })` no longer disconnects other tabs in the old room. `connect()` and `disconnect()` now run in order, and `disconnect()` lets go of the room immediately, so the old room is left once instead of twice.

A tab that joins a room whose socket another tab already opened now gets the room's session list, so its `ws.sessions` matches the other tabs' instead of starting empty.

A tab that closes, crashes or reloads now gives up its place in the room. Each tab holds a Web Lock for its lifetime and the worker waits on it; when the last tab in a room is gone the socket closes and the user stops appearing online. Without Web Locks (an insecure origin), a tab leaves its room on `pagehide`.

The client no longer depends on `comlink`: tabs call the worker over a small built-in `postMessage` protocol, and an error thrown in the worker reaches the tab as a `DelightError` (`send()` on a closed socket rejects with status 503).

`@delightstack/database` is now an optional peer dependency instead of a dependency, since the package only imports its types, and `@sveltejs/kit` is declared as an optional peer for the handle's types.

The Origin check refuses an `http:` origin for a request served over `https:`, even on the same host, since a network attacker can forge one where there is no HSTS. A TLS-terminating proxy (an `https:` origin on an `http:` request URL) still passes. `allowed_origins` entries are compared as origins, so case and a trailing slash no longer matter, and an `Upgrade: WebSocket` header in any case is checked like `websocket`.

Calling `disconnect()` while a `connect()` to another room is still leaving the old one no longer leaves the old room twice, which could close it for another client in the same tab.

A worker script that fails to load (a 404 after a deploy, a CSP block) or a worker that reports an error no longer stalls the client for good: pending calls reject with a 503 `DelightError`, and the next `connect()` builds a new worker and joins again, even to the same room.

A tab falls back to leaving its room on `pagehide` whenever the worker cannot watch its Web Lock (the worker has no Web Locks, or its lock request is refused), not only when the tab itself has none. In that fallback the tab also leaves when the page goes into the back/forward cache.

A page restored from the back/forward cache joins its room again instead of only checking the connection, so a tab the worker dropped while the page was cached comes back.

A tab joining an open room gets the session list in the answer to its own `connect()`, so the tabs already in the room no longer hear a `session:list` event on every other tab's join, and a tab that joins while the socket is reconnecting no longer gets the list from before the drop.
