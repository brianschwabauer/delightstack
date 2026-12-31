# @delightstack/websocket

## 3.1.0

### Minor Changes

- de77ce5: Works with SvelteKit 3 as well as SvelteKit 2.

  - The peer range is `^2.0.0 || ^3.0.0`, and the types resolve in both.
  - `createDevHandle` takes `env`: pass `env` from `cloudflare:workers`, where SvelteKit 3's Cloudflare adapter keeps the bindings. Without it, it patches `event.platform.env` as before.
  - Auth reads a visitor's place from the request when there is no `event.platform`, so sessions keep their city and country.
  - The auth and billing guards can send people to a sign-in or pricing page on another domain, which SvelteKit 3 otherwise refuses.

### Patch Changes

- Updated dependencies [de77ce5]
  - @delightstack/utilities@2.1.0
  - @delightstack/database@4.0.2

## 3.0.1

### Patch Changes

- 9e06ebd: Published straight from the repository's release workflow with npm trusted publishing, without a stored token.
- Updated dependencies [bf652ef]
- Updated dependencies [9e06ebd]
  - @delightstack/database@4.0.1
  - @delightstack/utilities@2.0.1

## 3.0.0

### Major Changes

- f227918: `createWebsocketHandle()` now passes the authorization result to `getWebsocket(event, session_meta)`, and the Durable Object should be picked from `session_meta.room`. The README's custom-auth example used to authorize one room and route by `?room=`, which let any signed-in user join any room by editing the URL. If your `getWebsocket` reads the room from the request, change it to `session_meta.room`. Routing by `locals.org_id` with the default authorization is equivalent and keeps working.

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

### Patch Changes

- Updated dependencies [fb1bed3]
- Updated dependencies [fb1bed3]
- Updated dependencies [e1c7472]
- Updated dependencies [fa294d9]
- Updated dependencies [fa294d9]
- Updated dependencies [fa294d9]
  - @delightstack/database@4.0.0
  - @delightstack/utilities@2.0.0

## 2.5.0

### Minor Changes

- 7e7aebf: - A connection ends when the session it was authorized with expires. The default `authorize` stores the session JWT's expiry as `expires_at`; once it passes, the server closes the connection (code 4001) before delivering anything else, and the client reconnects and is authorized again. Before, a user removed from an org kept receiving every change until their connection happened to drop.
  - New `closeUser(user_id)` and `closeUserSession(user_session_id)` close a user's connections right away (code 4003), for example from auth's `onOrgMemberChanged` and `onSignOut` hooks.
  - New `sendToUser(user_id, message)` and `sendToSession(ws_session_id, message)` send to one user's connections or to a single connection instead of the whole room.
  - A connection the server drops (dead or expired) now runs `onDisconnect`.

### Patch Changes

- 2d3fc7d: Depend on other delightstack packages by caret range instead of an exact version, so an app gets one copy of each (one `DelightError` class, so `instanceof` checks work across packages).
- Updated dependencies [2d3fc7d]
- Updated dependencies [a3b6364]
- Updated dependencies [282b3ef]
- Updated dependencies [22e5232]
  - @delightstack/database@3.2.4
  - @delightstack/utilities@1.5.0

## 2.4.3

### Patch Changes

- Updated dependencies [de45a71]
  - @delightstack/database@3.2.3

## 2.4.2

### Patch Changes

- Updated dependencies [1059254]
  - @delightstack/database@3.2.2

## 2.4.1

### Patch Changes

- Updated dependencies [6bfd061]
  - @delightstack/utilities@1.4.1
  - @delightstack/database@3.2.1

## 2.4.0

### Minor Changes

- ab7acba: `connect(room, { query })` appends query params to the connection URL in dev, in prod and to an explicit `url`. Use `ws.connect(org_id, { query: { org: org_id } })` to name the org, which the default auth resolver reads as `?org=`.

### Patch Changes

- Updated dependencies [75efc13]
- Updated dependencies [33eed4a]
  - @delightstack/database@3.2.0

## 2.3.0

### Minor Changes

- 09b2127: Close authorization leaks and fix correctness bugs in `DatabaseServer` and the websocket server.

  - New `DatabaseServer` option `broadcast_data` (default `true`). With `false`, websocket broadcasts carry `action`, `entity_type`, `id` and `sparse` but no `data`. Turn it off when read hooks hide rows from some members of the room.
  - `list()` cursors carry only the page position, the `order` they were made under and a hash of the query. Every other parameter comes from the request (after `beforeList`), so a hand-made cursor can no longer swap in its own `where`, `limit`, `highlight`, `fields`, `facets`, `distinct_on` or `vector`. Send the same query again with the cursor (only `limit` may change). A cursor from another ordering is a 400 (`cursor_order_mismatch`); one sent with a different `where`, `term`, `fields`, `facets`, `distinct_on`, `vector`, `sparse`, `highlight` or `source`, including a request carrying only the cursor, is a 400 (`cursor_query_mismatch`) instead of paging through the unfiltered table; a malformed one is a 400 (`invalid_cursor`) instead of silently restarting at page one. Every cursor made by the previous version, offset or keyset, is rejected with a 400 (`invalid_cursor`); start again from the first page. The query hash is taken after `beforeList` runs, so a hook that injects a value that changes between requests (for example `published_at: { lte: Date.now() }`) makes every later page fail with `cursor_query_mismatch`: such a hook must produce the same filter for every page.
  - A write that reuses a known `op_id` for a different kind of write, table or entity is a 409 (`operation_id_conflict`) and is not applied, instead of returning the other write's recorded result.
  - A duplicate unique value is a 409 (`unique_violation`, `detail` = the field) and a broken foreign key a 409 (`foreign_key_violation`), instead of a 500 carrying SQLite's message.
  - Sync pages never end inside a run of rows or deletions that share a timestamp, so such rows are no longer skipped. Each sync page reads at most `limit + 1` tombstones instead of every tombstone in the window.
  - A raw write's `updated_at` more than five seconds ahead of the clock is cut back to that, so one bad value can no longer push the table's sync clock into the future.
  - `releaseFileDeletions()` and term searches with a large filter stay under Durable Object SQLite's 100-parameter limit.
  - An unfiltered browse `list()` counts from the maintained document count instead of `COUNT(*)`. An explicit `tolerance` is off in a field with more than 200,000 distinct words, like the default. A number facet accepts at most 100 ranges (400 beyond).
  - The `/rpc` dev endpoint needs `env.DEV` to be `true` or `'true'`; the string `'false'` no longer enables it.
  - `allow_readonly` is no longer part of the public `DatabaseServerTransaction` type.
  - `DatabaseStub` gains `history`, `changesSince`, `operationChanges`, `revert`, `revertOperation`, `appliedOperation`, `pendingFileDeletions`, `releaseFileDeletion` and `releaseFileDeletions`.
  - README: the file read and clean-up examples resolve `store` through a map of known bindings instead of indexing `env` with a client-supplied name; corrected leftover `batchChanges`/`revertBatch`/`batch_id` names, the removed `/schema` export, and the old claim that objects, arrays and file references share the `json` overflow column.
  - websocket: `filterEntityChange` receives `data` and `sparse` as well, so a filter can decide by owner without a database read.
  - websocket: a rate-limited message no longer costs a token, so a sender is allowed again as soon as one refills instead of staying blocked for minutes. The ephemeral bucket now defaults to 60 tokens refilling 30 a second, enough for a presence cursor.
  - `schema.file()` takes `stores` (the store names a client may set on a reference) and `key_prefix` (what a client-written `key` must start with). `createDatabaseHandle()` rejects a create or update body whose file reference names a store other than the field's own `store` or one listed in `stores`, with a 400 (`file_store_not_allowed`), and a key outside `key_prefix` with a 400 (`file_key_not_allowed`). Writes through the Durable Object stub, and data a `before*` hook returns, are not restricted.
  - `DatabaseStub.create` and `ScopedDatabase.create` accept data without `.default()` fields, like the client's `db.create`.
  - websocket: when a connection attempt closes without ever opening, the client worker asks the same URL once over plain HTTP; a 401 or 403 stops the retries and sets the new `ConnectionStatus` value `'unauthorized'` on every tab, until `connect()` is called again or the tab wakes. `createWebsocketHandle()` now authorizes every request to its path and answers an unauthorized one with 401, upgrade or not.

### Patch Changes

- Updated dependencies [2b90ee4]
- Updated dependencies [09b2127]
- Updated dependencies [6e97deb]
  - @delightstack/database@3.1.0
  - @delightstack/utilities@1.4.0

## 2.2.6

### Patch Changes

- Updated dependencies [9c89d53]
  - @delightstack/utilities@1.3.3
  - @delightstack/database@3.0.5

## 2.2.5

### Patch Changes

- Updated dependencies [0964acc]
  - @delightstack/utilities@1.3.2
  - @delightstack/database@3.0.4

## 2.2.4

### Patch Changes

- Updated dependencies [8a84565]
  - @delightstack/utilities@1.3.1
  - @delightstack/database@3.0.3

## 2.2.3

### Patch Changes

- Updated dependencies [3112675]
  - @delightstack/utilities@1.3.0
  - @delightstack/database@3.0.2

## 2.2.2

### Patch Changes

- Updated dependencies [0bd4e50]
  - @delightstack/database@3.0.1

## 2.2.1

### Patch Changes

- 8d69525: Every relative import in the built `dist/` is now a complete ESM specifier.

  The source files imported their siblings the way a bundler lets you — `from './error.helper'`,
  `from './helpers'`, `from './auth.client.svelte'` — and `svelte-package` copies specifiers
  through untouched, so the published `dist/` inherited them. Vite, esbuild and Rollup resolve
  those by probing for extensions and `index` files; Node's ESM loader does not. So the packages
  worked in every bundled context and failed the moment plain Node imported them — a SvelteKit
  SSR render step, a Vitest file that had not inlined the dependency, a one-off script — with
  `Cannot find module`.

  Relative specifiers now carry `.js` (a `.svelte.ts` rune module is `./x.svelte.js`), and
  directory imports name their `index.js`. `scripts/check-dist-specifiers.mjs`, wired into the
  root `build` and `test`, walks every `packages/*/dist/**/*.js` and fails the build on an
  incomplete relative specifier, so this cannot come back. No public API changed.

- Updated dependencies [8fbf08d]
- Updated dependencies [8fbf08d]
- Updated dependencies [d1eeda8]
- Updated dependencies [8d69525]
  - @delightstack/database@3.0.0
  - @delightstack/utilities@1.2.2

## 2.2.0

### Minor Changes

- a20831d: A long-idle tab no longer goes permanently offline. The worker gave up after 20 reconnect attempts (about 8 minutes), so a laptop that slept through an outage stayed disconnected until the page was reloaded. It now:

  - retries forever, with the backoff still capped at 30s;
  - treats a socket that has delivered nothing (not even the server's auto-pong) for 70s as dead and replaces it, instead of trusting a connection that only looks open after sleep or a network change;
  - re-checks the connection when the tab becomes visible, regains focus, or the network comes back. A connection that is down reconnects at once; one that looks up is probed with a ping and replaced if nothing answers within 5s. Call `ws.checkConnection()` to trigger the same check yourself.

  New `ws:reconnected` event fires when the socket comes back after a drop, and `databaseHooks()` now supplies `onReconnect`, so a `DatabaseClient` catches up on the changes it missed while disconnected. `ws:disconnected` now also fires when a live socket drops into `reconnecting`, and `isLive`'s grace window starts at that moment.

### Patch Changes

- Updated dependencies [74b702f]
  - @delightstack/database@2.6.0

## 2.1.9

### Patch Changes

- Updated dependencies [2721e99]
  - @delightstack/utilities@1.2.1
  - @delightstack/database@2.5.1

## 2.1.8

### Patch Changes

- Updated dependencies [51e8b8e]
  - @delightstack/database@2.5.0

## 2.1.7

### Patch Changes

- Updated dependencies [e77bd9d]
  - @delightstack/database@2.4.0

## 2.1.6

### Patch Changes

- Updated dependencies [1987750]
- Updated dependencies [03ae5c9]
- Updated dependencies [a3e0a38]
  - @delightstack/database@2.3.0
  - @delightstack/utilities@1.2.0

## 2.1.5

### Patch Changes

- Updated dependencies [538b8e7]
  - @delightstack/database@2.2.5

## 2.1.4

### Patch Changes

- Updated dependencies [5ba5968]
- Updated dependencies [1c7c095]
  - @delightstack/database@2.2.4

## 2.1.3

### Patch Changes

- Updated dependencies [fe9d902]
  - @delightstack/database@2.2.3

## 2.1.2

### Patch Changes

- Updated dependencies [b0708c9]
  - @delightstack/database@2.2.2

## 2.1.1

### Patch Changes

- Updated dependencies [a4de607]
  - @delightstack/database@2.2.1

## 2.1.0

### Minor Changes

- f23eed0: `filterEntityChange` gates entity-change broadcasts per session.

  `entityChanged` (and the batched `entitiesChanged`) sent every `entity:*` frame to every socket in the room, so any client that could connect saw every write regardless of what that user was allowed to read. `WebsocketServerConfig` now takes an optional `filterEntityChange(change, session)` — return `false` to withhold that event from that session. `change` carries `{ action, entity_type, id }`; the payload is deliberately not passed, so the decision is made on identity, not on data the filter would have to trust.

  Only `entity:*` events pass through the gate — presence (`session:*`) and custom `broadcast()` calls are untouched, and with no filter configured the existing single-serialize broadcast path runs exactly as before. When a filter is configured the message is still serialized **once** and reused for every admitted socket, so the cost of the gate is one predicate call per session, not one `JSON.stringify` per session. A filter that throws withholds the event from that one session and logs once per broadcast; the rest of the room is unaffected.

  Session metadata is captured at connect time and restored from the hibernation attachment, so a permission change takes effect when the client reconnects, not mid-connection.

### Patch Changes

- Updated dependencies [7b6f516]
- Updated dependencies [f23eed0]
- Updated dependencies [c46dd5f]
  - @delightstack/database@2.2.0

## 2.0.1

### Patch Changes

- Updated dependencies [738c56e]
  - @delightstack/database@2.1.0

## 2.0.0

### Major Changes

- d86752e: v2 simplification: one reactive handle API, zod removed, and a much smaller surface.

  **Client — three reactive handles replace five overlapping read APIs.** `db.get(type, id)` returns a cached reactive `EntityHandle` (`.value`, `.status`, `await .load()`), `db.entity(type, id)` stays the editing wrapper (now with `.load()` returning the entity and a `status` getter), and `db.list(type, query)` returns a reactive `ListHandle` — the merger of the old `db.list` and `db.watch` — with live `results`/`docs`/`count`/`has_more`/`mode`, a live `query`, `loadMore()`, and one-shot `await .load()` that also works on SSR. Removed: `db.watch` (`DatabaseWatch`), `db.read` (`EntityReader`), `EntityState.from`, `markHydrated`, the worker RPCs `getSearchMode`/`isSynced` (every result now carries `mode: 'client' | 'server'` — the live routing decision, per result), and `SearchResult.elapsed`. `WatchStatus` is renamed `HandleStatus`. The old `$derived(await db.get(id))` pattern becomes `db.get(id).value` or `$derived(await db.get(id).load())`.

  **Schema — zod is gone.** Validation is in-house and dependency-free; `parse()` behavior is unchanged except failures now throw `DelightError` (status 400, `issues` attached) and format checks compose with `min`/`max` (zod silently dropped a `min` when a format replaced the base schema). The zod-passthrough builder methods (`endsWith`, `transform`, `refine`, `gte`/`lte`, `prefault`, `multipleOf`, …) are deleted — `.check(fn)` is the custom-validation escape hatch and `.step(n)` sets the form step. `table()` now takes 2 generic parameters instead of 12, `Database.Table` is the one table type (`Database.AnyTable` remains as a deprecated alias), and `config.table_definition` is a plain `Record<string, string>`.

  **Server.** `createDatabaseHandle` supports only the `tables` + `hooks` mode (`tables` is required); `defineRoute` and the `routes` array are removed, and the sync endpoint is POST-only. `DatabaseSyncRequest` drops the top-level `start_updated_at`/`end_updated_at`/`limit` — ranges and limits are per-entity in the `entity` map (still one request for any number of entity types; `config_version` is now optional). The batch array overload of `DatabaseServer.get()` is removed, as are the never-read `event.user_id` fields on transaction operations. `SqlServer` moved into `@delightstack/auth` (it was auth-private in practice); `@delightstack/database` keeps `prepareSql`/`SqlTaggedTemplate`.

  **Websocket.** `EntityChangedMessage.user_id` is removed and `entityChanged` is now `(action, entity_type, id, data?, sparse?)` — the `user_id` slot was never populated.

  Internals: the search subsystem's three engines now share `core/pipeline.ts`/`core/dictionary.ts`/`core/schema_fields.ts` (golden vectors unchanged — behavior is frozen), and roughly 5,600 net lines were deleted across the packages.

  **DX round (same release).**

  - **Root entry is schema + types only.** `@delightstack/database` no longer re-exports `/server` — import `createDatabaseHandle` from `@delightstack/database/server`. The unused `./schema` export is removed. A schema-only import can no longer drag the SvelteKit handler into a worker/client bundle.
  - **`prepareSql`/`SqlTaggedTemplate`/`SqlPreparedQuery`/`SqlQueryFn` moved to `@delightstack/utilities`** (re-exported from `@delightstack/database/server` for compatibility). `@delightstack/auth` now depends only on utilities — not on the database package.
  - New **`DatabaseStub<Config>`** type: the async RPC projection of `DatabaseServer`, so a Durable Object stub can be cast once at the boundary (`event.locals.db`) and stay fully typed everywhere — no more hand-written `unknown`-typed RPC interfaces in `app.d.ts`.
  - New **alarm registry**: `DatabaseServer.registerAlarm(name, fn)` + a base `alarm()` that runs every registered handler with per-handler error isolation. `imageProcessing()` and `aiProcessing()` self-register, so subclasses no longer hand-write an `alarm()` fan-out. New `DatabaseServer.instanceName(ctx)` (static) and `this.instance_name` recover the `idFromName()` key without casting `ctx.id`.
  - **Typed database ↔ websocket contract.** `DatabaseBroadcast`, `DatabaseClientHooks`, and `DatabaseEntityChange` are exported from the database root; `WebsocketServer` `implements DatabaseBroadcast` and `WebsocketClient.databaseHooks()` returns `Required<DatabaseClientHooks>` (websocket gains a type-only dependency on database; `EntityChangeEvent` is now an alias of `DatabaseEntityChange`). Drift between the packages is now a compile error.
  - **`foreignKey` accepts the referenced table object** (`table: organizationTable`) as well as its name string — a typo'd reference becomes a compile error.
  - `@delightstack/ai`: the `ws` option is now the minimal `AiBroadcastChannel` (`broadcast()` only), satisfied by a `WebsocketServer` DO stub directly — no more `as unknown as WebsocketServer` at the call site. The AI tables also stop declaring `created_at`/`updated_at` (auto-managed epoch-ms numbers in v2; the old datetime-string declarations threw at table-definition time).

  **Follow-up round (same release).** `ListHandle.results`/`docs` renamed to `hits`/`items` (`SearchResult.docs` → `items`; hit objects keep `{ id, score, document }`). `createDatabaseHandle`'s `sync` option now defaults to `true`. `and`/`or`/`not`/`$derived` are reserved field names (compile-time + runtime errors — they collide with the where-clause grammar and the internal derived-values store). `sparse: false` routes client queries to the server automatically, and `source: 'client'` combined with it is an error like `vector`. Validation gained a coercion stage shared by `parse()` and the form standard schema (previously the form path was strict where `table.parse` was liberal): `Date` → epoch ms for `number()` fields (including `created_at`/`updated_at`) or ISO text for `.date()`/`.time()`/`.datetime()` fields, `URL` → `.href` for `.url()` fields, whole numeric strings → numbers, `'true'`/`'on'`/`'false'`-style tokens → booleans, typed arrays → plain `vector()` arrays, and `{ latitude, longitude }` → `{ lat, lon }` geopoints — ambiguous conversions (JSON strings, ISO text into plain number fields) are deliberately not attempted, and unformatted string fields still reject `Date`s. Several builder methods returned as in-house implementations: `startsWith`/`endsWith`/`includes`, the transforms `trim`/`toLowerCase`/`toUpperCase`/`normalize` (run before validators, in declaration order), and exclusive bounds `gt`/`lt`; `.step(n)` now validates divisibility (decimal-safe) in addition to setting the form step attribute. New `db.signOut()` wipes all locally persisted data (IndexedDB entity cache, sync cursors, and search index) with freeze-then-wipe semantics — no UI repaints between the call and the app's navigation — `init()` after sign-out restores a working client. `DatabaseClient`'s lifecycle booleans are consolidated into **`db.status`** (`'idle' | 'initializing' | 'ready' | 'signed_out'`) — `initialized`, `hydrated`, and `signed_out` are removed (`hydrated` is now internal); the `syncing`/`synced` booleans remain.

### Patch Changes

- Updated dependencies [d1b53f6]
- Updated dependencies [6ff9e97]
- Updated dependencies [433c6a4]
- Updated dependencies [b53372b]
- Updated dependencies [d86752e]
  - @delightstack/database@2.0.0
  - @delightstack/utilities@1.1.0

## 1.0.2

### Patch Changes

- 16f9b7f: Fix silent client-index document loss during large/live syncs (the "empty inbox" incident):

  - **Sync pages apply resiliently.** `insertMultiple` throws at the first invalid document, which silently dropped the rest of the page while the synced window still advanced — those documents were never refetched. Pages now fall back to per-document application, so one bad document costs only itself (loudly logged), never the page tail.
  - **Websocket entity events now carry the server's sparse (search-index) projection.** Clients previously inserted the FULL entity into an index built for the sparse schema; validation failures (arrays/objects/nulls) after the remove-before-insert silently evicted the document from the local index. The client indexes the `sparse` payload when present, projects full entities to the index schema otherwise, and rolls the synced window back + resyncs if an insert still fails.
  - **The client→server search-mode switch now measures the actual index size** (`count()`), not cumulative inserts — a live backfill re-syncs the same documents repeatedly and inflated the old counter past the threshold, abandoning the client index mid-sync.
  - **Equal-timestamp runs are never split across sync pages.** The server fetched exactly `limit` docs from Orama, so the "never split equal timestamps" trim could not see past the cut; the next page's exclusive boundary then skipped the rest of the run permanently. The fetch now grows until the boundary run is fully covered (legacy data only — writes get strictly monotonic timestamps).

- Updated dependencies [0c92f48]
  - @delightstack/utilities@1.0.1

## 1.0.0

### Major Changes

- 8420739: First stable release (1.0.0). The DelightStack packages now version together at a coordinated, stable 1.0. This bump declares the public API of each package stable; individual packages may not have changed since their previous release.

### Patch Changes

- Updated dependencies [8420739]
  - @delightstack/utilities@1.0.0
