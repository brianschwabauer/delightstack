# @delightstack/database

## 4.0.2

### Patch Changes

- de77ce5: Works with SvelteKit 3 as well as SvelteKit 2.

  - The peer range is `^2.0.0 || ^3.0.0`, and the types resolve in both.
  - `createDevHandle` takes `env`: pass `env` from `cloudflare:workers`, where SvelteKit 3's Cloudflare adapter keeps the bindings. Without it, it patches `event.platform.env` as before.
  - Auth reads a visitor's place from the request when there is no `event.platform`, so sessions keep their city and country.
  - The auth and billing guards can send people to a sign-in or pricing page on another domain, which SvelteKit 3 otherwise refuses.

- Updated dependencies [de77ce5]
  - @delightstack/utilities@2.1.0

## 4.0.1

### Patch Changes

- bf652ef: The first copy of a large table is written to the browser in short steps instead of one long one. Closing the tab in the middle no longer makes the next open wait (about 10 seconds with 3,000 long stories), and the copy goes on where it stopped instead of starting over. Reads no longer wait behind it either.
- 9e06ebd: Published straight from the repository's release workflow with npm trusted publishing, without a stored token.
- Updated dependencies [9e06ebd]
  - @delightstack/utilities@2.0.1

## 4.0.0

### Major Changes

- fb1bed3: `createDatabaseHandle`'s `requireAuth` (on by default) now covers reads too: `GET /api/<entity>` and `GET /api/<entity>/<id>` answer a 401 without `event.locals.session`, before any hook runs, the same as writes and the sync endpoint already did. Before, anyone could page through a table with `?sparse=false` and get whole rows. An app that serves reads to signed-out visitors must pass `requireAuth: false` and check its writes in `beforeCreate`, `beforeUpdate` and `beforeDelete`.

  An `afterCreate`, `afterUpdate` or `afterDelete` hook that throws no longer turns a committed write into an error response. The error is logged with `console.error` and the client gets the created or updated row (or the 204). Before, the client's outbox retried a write that had already happened, and the hook ran again.

  `Database.table()` throws when a table would need more than the 100 columns Durable Object SQLite allows, counting its fields, the internal `json` and `_w` columns, the timestamps and the generated search columns, and names the table and the count. Before, such a table failed inside the Durable Object constructor and took every request to the tenant down. A table that fails to be created, or whose generated search columns can't be migrated, is now logged and reported by `schemaReport()` (`missing_table`, or the new `search_columns_failed` drift kind) instead of failing the constructor, and stale search columns are no longer dropped before the column check runs.

  The JSON column move, the change-capture drain, the change-log and op-log retention sweeps and auto-embedding now arm their alarm again when `getAlarm()` reports a time in the past. Workerd keeps reporting that time after it abandons an alarm that kept crashing, so this work used to stop for good.

  Every alarm `DatabaseServer` and its integrations arm now goes through one new public method, `armAlarm(at)`. Calls run one at a time, and each sets the Durable Object's alarm to `at` only when nothing earlier is pending, so one subsystem can no longer push back another's alarm. Before, the change-log and op-log sweeps read the alarm and set their next-day time a moment later, and could overwrite a search rebuild's "now", leaving the rebuild waiting a day. An app that sets the alarm itself with `ctx.storage.setAlarm` should call `armAlarm` instead, or it can still push back the database's own work.

  `armAlarm()` now remembers the earliest time it armed until the alarm fires, and leaves the alarm alone for any later target. Before, an alarm armed for "now" already read as a past time a moment later, was taken for an abandoned one, and was replaced by the next later target: a search rebuild's "now" could wait 10 s behind auto-embedding's backoff or an image retry, or a day behind the change-log sweep. A subclass that overrides `alarm()` must call `super.alarm()`, which also tells `armAlarm()` the alarm has fired; without it, nothing is armed later than the last time it set.

  The server and schema types no longer use `any`. What changed, and what a caller may now have to narrow or cast:

  - `exec()` on `DatabaseServer`, `SqlDatabase`, `ScopedDatabase` and `DatabaseStub`, and a transaction's `exec.bindings`, take `unknown[]` bindings instead of `any[]`. Any argument still compiles.
  - A transaction's `create.data` and `update.data` are `object` instead of `any`, and a result's `entity.data` is `Record<string, unknown> | undefined`. Code that read a field off `entity.data` and used it as a string or number must check or cast it.
  - `get(type, id, expand)` types each `expanded` entry as `Record<string, unknown>` instead of `any`.
  - The `Meta` type parameter of `DatabaseServer`, `DatabaseStub` and `scoped()` defaults to `Record<string, unknown>`, so `getMeta()` without an explicit `Meta` returns values that must be narrowed. Pass your own `Meta` type to keep them typed. `scoped()` no longer constrains `Meta`.
  - `DatabaseSyncRequest<C>` constrains `C` to `Record<string, unknown>`, and `DatabaseSyncResponse<C>` to `Record<string, Database.Table>`.
  - `table.parse(data)` takes `unknown`, and `Database.Table.toSparse(data)` takes `Record<string, unknown>`.
  - A `FieldCheck` (the functions `.check()` stores in `checks`) takes `unknown`.

### Patch Changes

- fb1bed3: A write to one row now refetches only the `db.get` handles reading that row. Before, every create, update or delete in the tab refetched every live `db.get` handle from the worker.

  Entities that come back from `db.get`, `db.entity` or a write no longer remove derived fields from the local search index. Before, a full entity loaded after a sync replaced the indexed document without its `.derived()` fields, so local searches and filters on those fields stopped matching that row until the next sync.

  The shared worker no longer drops the live subscriptions of a tab that is busy or in the background. Each `DatabaseClient` holds a Web Lock for its lifetime, and the worker's dead-tab sweep only removes the subscriptions of clients whose lock is gone. In a browser without Web Locks, a slow ping no longer drops a subscription. A list handle whose subscription the worker no longer knows now subscribes again instead of going quiet.

  `db.synced` turns `true` only after a background sync caught every client-mode entity up with the server. Before, a sync that failed on the network, stopped at its page cap, or was skipped because another tab held the sync lock still set it. `db.syncing` and `db.synced` are documented to match.

  The client and its worker now talk over a small built-in message protocol, so the `comlink` dependency is gone, and `fast-equals` is replaced by the package's own deep equality. Errors thrown in the worker still reach the app as `DelightError` with the same status and code. Nothing changes in app code.

  A live `db.get` handle no longer leaves one registered callback behind in the tab for every refetch. The worker connection now registers a function once however many calls pass it, and drops it when the worker has let go of every copy; reads made while a live feed keeps the cache current (`isLive`) register no refresh callback at all.

  In a browser without Web Locks (an insecure context, such as a phone reaching a dev server by LAN IP over http), the shared worker now drops the subscriptions of a tab whose liveness ping has gone unanswered for five sweeps in a row, about five minutes. Before, a closed tab's subscriptions stayed in the worker for as long as it ran. Any answer starts the count over.

  After `setScope()` moves a client to another database, anything it could not unhook from the old shared worker (a subscribe still unanswered when the switch stopped waiting) is now dropped by that worker's dead-tab sweep. The client takes a new Web Lock name when it leaves a worker, so the old name is free.

  A create or update whose server response leaves a derived field's indexed value in place now starts a sync of that table, so local search sees the new derived value (for example `badge: s.string().derived((d) => 'badge' + d.rank)` after `update(id, { rank: 2 })`) without waiting for the next app-driven sync or push.

  `db.synced` is no longer set by a narrower sync that happened to be running: a sync asked for while another run covering fewer tables is in flight now runs after it and reports on its own tables. A boot sync that did not catch up (for example skipped because another tab's dedicated worker held the sync lock) is retried once, 5 seconds later.

  A worker call waiting on a callback whose worker-side copy was garbage-collected now rejects with a 410 `callback_released` instead of never settling.

  A synced document (`Database.SearchEntity`, and `IndexedDocument` under it) still accepts any key, but a key the schema doesn't declare now reads as `unknown` instead of `any`. Declared fields keep their types. Code that read an undeclared key and used it directly must check or cast it. A table typed only as `Database.Table` (an image table from `defineImageTable()`) has no declared fields, so apart from `id`, `created_at` and `updated_at` every field of its documents reads as `unknown`.

- fa294d9: An edit made while an earlier write to the same row is still being sent no longer flickers away. The server's answer to the earlier write replaced the local row, so creating a row and renaming it at once showed the old name again until the rename was answered, and a row created and deleted at once came back for a moment. The answer now has this device's unsent changes to that row applied on top of it.
- fa294d9: The offline outbox no longer holds an IndexedDB connection across a request. A drain took the connection once and used it after each `send`, so when the worker reopened the database in between (a server `config_version` bump, which a fresh device's first sync brings in while its first create is in flight), removing the sent row threw `InvalidStateError: The database connection is closing`, the drain logged `outbox drain failed`, and the row was sent a second time. Every store access now looks the live connection up in the same tick it starts a transaction, and waits out a reopen in progress. `OutboxOptions.getDatabase` may return a promise to wait on while the connection is being reopened; the worker's returns its reopen, and returns `null` once its scope has moved on. With no connection and nothing reopening it, a drain now fails (logged, its last `pending_count` kept, tried again on the idle tick) instead of reading the queue as empty, and the app hears that the attempt ended. A drain of an outbox that has been `stop()`ped, because the worker moved to another database, writes nothing more and reports nothing more.
- fa294d9: Offline edits now go out as soon as the device is back online. Before, the outbox kept waiting out the backoff it had built up while offline (up to 30 seconds), so a change made offline could sit unsent, and `sync_state` read `'offline'`, for several seconds after the connection returned. Now coming back online sends the queue at once. This works even when the shared worker misses the browser's `online` event, because each tab passes its own on. The retry count is kept, so if that first try fails the queue backs off from where it was. The 30-second tick, returning to the foreground and `db.drainOutbox()` still respect the backoff, and mutations the server rejected stay failed.
- Updated dependencies [e1c7472]
  - @delightstack/utilities@2.0.0

## 3.3.0

### Minor Changes

- 188db20: `createDatabaseHandle` can refuse an update made from a stale row. Name the field that changes with every version, `version_fields: { document: 'rev' }`, and the write only goes through while the row still has the value `beforeUpdate` saw. Of two updates sent from the same version, the second gets a 409 (`entity_changed`) and nothing of it is written. Before, both could pass the hook's own check and the second silently overwrote the first.

  `update()` takes the same check directly: `db.update(type, id, data, { expected: { rev: 3 } })` compares inside the transaction that writes. The options type is exported as `UpdateOptions`.

### Patch Changes

- 0475738: The routes of the database, auth, billing and image handles no longer send the text of a server failure to the browser. From status 500 up the answer is "Something went wrong on our side. Try again in a moment." with the status and code, and the error itself goes to the server log with the package's name in front. Below 500 the message and code are the ones that were thrown.

  A request body that isn't valid JSON is a 400 (`invalid_json`, "The request couldn't be read.") in the auth, billing and database routes. In auth it was a 500.

  `@delightstack/utilities` exports what they use: `publicError(error, context)` for the answer and the log, `readJson(request)` for the body, and `SERVER_ERROR_MESSAGE`.

- Updated dependencies [91e6bbe]
- Updated dependencies [0475738]
  - @delightstack/utilities@1.7.0

## 3.2.7

### Patch Changes

- bd6ef64: `destroy()` works on a database that has set an alarm (it failed with `SQLITE_AUTH`, which was every database after its first day's housekeeping), and it resolves for the caller instead of always rejecting with "Destroyed database"

## 3.2.6

### Patch Changes

- f7d4a01: Reads, searches and queued writes no longer fail with "The database connection is closing" while the browser's database is being upgraded, which happened on the first sync in a new browser and after a schema change.

## 3.2.5

### Patch Changes

- b483666: `prepareSql` and its types are no longer re-exported. Import them from `@delightstack/utilities`.
- Updated dependencies [b483666]
  - @delightstack/utilities@1.6.0

## 3.2.4

### Patch Changes

- 2d3fc7d: Depend on other delightstack packages by caret range instead of an exact version, so an app gets one copy of each (one `DelightError` class, so `instanceof` checks work across packages).
- 282b3ef: - An update or create body with a `__proto__`, `constructor` or `prototype` key no longer writes into `Object.prototype` on the server. Before, any user who could edit one row could make read-only fields writable for every request on that Durable Object.
  - Adding a `.unique()` field or a required foreign key to a table that already has rows no longer stops the database from starting. SQLite can't `ADD COLUMN` either one: the unique field is added with a unique index in its place, and the required foreign key is added nullable (the existing rows have nothing valid to reference), which `schemaReport()` shows as drift until a migration backfills it. Any other column SQLite refuses is logged, listed as missing in `schemaReport()` and retried on the next wake.
  - `list()` cursors return every row exactly once when the sort field has repeated or empty values. A cursor now continues after the last row's position in the full ordering (the sort fields, empty values last, then the primary key) instead of after its sort value alone. Cursors from earlier versions are refused with `invalid_cursor`.
  - A non-integer `limit` on `list()` or `sync()` is truncated instead of reaching SQL.
- Updated dependencies [a3b6364]
- Updated dependencies [22e5232]
  - @delightstack/utilities@1.5.0

## 3.2.3

### Patch Changes

- de45a71: A transaction sent with an `op_id` no longer fails with `SQLITE_TOOBIG` when its results are large. The op log used to store the whole result array as one JSON value, so a big cascade (for example trashing a folder of ninety documents) passed SQLite's per-value limit and rolled back the write itself. Each operation's result is now its own op-log row, so the size is bounded by the row it describes; a replay and `appliedOperation()` still return the original array. Transaction results also get the same rule creates and updates already had: blob columns are recorded as omitted and vectors are dropped.

## 3.2.2

### Patch Changes

- 1059254: String keys and other `enum`-indexed strings now type as `string` (not `string | number`), and a bare value is accepted in `where` for them. The change-capture trigger splits a wide table's before-image across `json_object` and `json_set` calls of at most 101 arguments, so a history table with more than 63 columns no longer fails `CREATE TRIGGER` under workerd's 127-argument cap. The flaky worker-search equivalence test now uses the table's own index schema.

## 3.2.1

### Patch Changes

- Updated dependencies [6bfd061]
  - @delightstack/utilities@1.4.1

## 3.2.0

### Minor Changes

- 33eed4a: - Each `db_name` gets its own worker. Tabs on the same `db_name` still share one SharedWorker, and a tab on another org no longer takes over the other tabs' worker, so two tabs on two orgs both stay live.
  - `setScope()` to another `db_name` unhooks the client from the old worker and releases it, then connects to the new one. It no longer switches other tabs.
  - Two `DatabaseClient`s with different `db_name`s in one tab now work independently.
  - A write still in flight when the client leaves a worker gets up to 2 seconds to finish, then rejects with `scope_changed` (409) instead of never settling.
  - New `headers` option: sent on every request the client and its worker make (reads, writes, sync, the offline queue, background refreshes, `fetch`, `uploadImage`). Use `headers: { 'Org-ID': org_id }` to name the org. `setScope()` accepts `{ headers }` too.
  - `signOut({ databases })` now tells a tab that has one of those databases open to drop it, instead of that tab reopening it empty and showing empty lists.

### Patch Changes

- 75efc13: ListHandle: live pushes keep landing after `refresh()`, or after a query change that was answered once while the subscription was still connecting. The one-shot claimed a newer sequence token than the worker's subscription knew, so every later push was dropped as stale and the list froze until a reload.

  `db.update()` accepts patches again for a table typed only as `Database.Table` (such as the one `defineImageTable()` returns). 3.1.0's readonly-field check read every key of an erased table as readonly, so each field of the patch was typed `never`.

## 3.1.0

### Minor Changes

- 2b90ee4: Fix correctness bugs in the database client and its worker.

  - Switching `db_name` (`setScope`) while a sync, write or query is in flight no longer writes one org's rows into the other org's local database. The worker abandons the old scope's work and drops its list subscriptions and outbox listeners. `setScope(db_name, { hooks })` accepts new websocket hooks.
  - Rows changed by a sync page now drop the worker's cached copy and refresh `db.get` readers, except rows with mutations still queued in the offline outbox: their cached copy (with the local edit) stays, and a read that reaches the server returns the server's row with the queued mutations applied on top. A websocket event without `data` drops the cached row so readers refetch it, and event `data` refreshes only rows already in the entity cache.
  - A sync page or websocket event older than the version already indexed is skipped, and a recently deleted row cannot be brought back by a page fetched before the delete.
  - Offline outbox: a mutation the server rejects is rolled back locally (a rejected create's row removed; a rejected update or delete refetched from the server). 408, 425 and 429 retry, honouring `Retry-After`. A 401 pauses the queue with every row kept (a 403 fails that mutation like any other 4xx, so it cannot block the rest); `sync_state` gains `'unauthorized'`, and the queue resumes on the next `init()`, `online`, the app returning to the foreground, or `db.drainOutbox()`. A successful read does not resume it. A `Retry-After` longer than 5 minutes is cut back to 5 minutes. Every connected tab now receives outbox state.
  - Without a live websocket, the client syncs again on `online` and when the tab becomes visible, at most every 30 seconds.
  - `EntityState.save()` sends only the fields that changed (nested objects as a nested patch) and keeps edits typed while the save was in flight. With `offline: true`, the answer to that patch is the worker's local copy, which may hold only the indexed fields and the patch; `save()` merges it over the value it saved, so other fields stay in `value` and `server_value`. An offline update of a row with no cached copy no longer caches that partial copy (the next `db.get` reads the server's row with the queued edit on top). A second concurrent `load()` resolves with the entity. A 404 settles as `'ready'` with `server_value === null`; any other failed load is `'error'` with a `DelightError` carrying the status (the worker's `get()` now rejects on non-404 failures instead of resolving `undefined`).
  - `db.create/update/delete` wait for an in-flight `init()` and reject with a 503 (`worker_unavailable`) when there is no worker, instead of resolving `undefined`. A failed `init()` sets the new `status` value `'error'` and exposes `db.error`. A second `init()` no longer registers the websocket hooks twice.
  - A list handle stopped while subscribing no longer leaks a worker subscription. List handles are keyed by `source` as well as the query, and handles only ever used through `.load()` are evicted LRU like `db.get` handles. `db.entity(type)` drafts without an id are no longer cached or shared.
  - `destroy()` on one client no longer closes the worker connection other clients in the tab use.
  - IndexedDB writes resolve when their transaction commits and reject when it aborts, instead of reporting success early or hanging. Sign-out no longer hangs on a connection that never releases the database.
  - Types: `db.create()` accepts data without `.default()` fields; `db.update()` takes a deep partial and rejects `id`, `created_at`, `updated_at` and readonly fields. New exported types `CreateInput` and `UpdatePatch`.
  - After `setScope()` (or `init()` again after `signOut()`), list and `db.get` handles a component still reads are cleared and subscribe again against the new scope, so they keep updating; cached `db.entity()` instances drop the previous scope's row and unsaved edits and load again on their next read. A background refresh started before the switch is not delivered to them. Handles nothing reads are dropped.
  - A live push, background refresh or `load()` that lands while an `EntityState` has unsaved edits now updates the fields the user has not edited (nested objects field by field) and keeps the edited ones, so the next `save()` no longer sends another client's change back with its old value.
  - Offline and optimistic updates merge a nested partial patch into the local row the way the server does (objects key by key, arrays and binary values replaced, `null` clears), instead of replacing the whole nested object.
  - A delete is only remembered (to stop a stale page bringing the row back) when a server time is known for it; the client's clock is no longer used, so a client clock running ahead cannot drop a legitimate re-create.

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

- Updated dependencies [6e97deb]
  - @delightstack/utilities@1.4.0

## 3.0.5

### Patch Changes

- Updated dependencies [9c89d53]
  - @delightstack/utilities@1.3.3

## 3.0.4

### Patch Changes

- Updated dependencies [0964acc]
  - @delightstack/utilities@1.3.2

## 3.0.3

### Patch Changes

- Updated dependencies [8a84565]
  - @delightstack/utilities@1.3.1

## 3.0.2

### Patch Changes

- Updated dependencies [3112675]
  - @delightstack/utilities@1.3.0

## 3.0.1

### Patch Changes

- 0bd4e50: Fewer rows written per create. A table with nothing to search (no `.searchable()` text fields and no vectors) no longer writes an empty `search_documents` row for every entity; its sync clock, `doc_count` and tombstones work as before. The rows older versions wrote are cleared once, on the next wake, without making clients resync. Every create on every table also writes its `search_state` row once instead of twice (the clock and the count in one statement). On an append-only audit log this is 9 rows per insert down to 6.

## 3.0.0

### Major Changes

- d1eeda8: SQL-first: raw SQL writes are caught up, numbered migrations, one column per field

  Raw SQL is now a first-class way to write, not only to read. Triggers on every entity table
  record writes that bypass the library (`exec()`, `ctx.storage.sql`, foreign-key cascades) and
  `drainChanges()` catches them up: search index, a fresh `updated_at` for sync, history, file GC,
  auto-embeds and websocket broadcasts. Library writes are told apart by a `_w` marker flipped in
  the same statement, so they cost no extra billed row.

  - **Migrations**: `new DatabaseServer(tables, ws, ctx, env, { migrations })` runs numbered
    migrations in order on wake, before the additive schema pass. Helpers `alterColumn` (column
    swap), `rebuildTable` (refuses tables other tables reference, since dropping them cascades into
    child rows) and `dropColumn`. A failing migration rolls back without taking the database down;
    `preflight: true` + `checkMigrations()` dry-runs against real data first. While a migration is
    pending, the automatic additive pass waits (except the library's own columns), so migrations
    always see the previous schema.
  - **`schemaReport()`**: migration status, drift from the declared schema with the fix for each,
    failed indexes, pending catch-ups, database size. A unique index the data violates is now
    reported instead of throwing out of the constructor.
  - **`SqlDatabase`**: the lower layer (migrations, typed `exec`, `execMany`, `explainSql`,
    `databaseSize`) for Durable Objects with no declared schema. `DatabaseServer` extends it.
  - **`execMany(statements)`**: up to 100 read-only statements in one round trip, one snapshot.
  - **`capture_raw_writes: false`** table option, for internal ledgers only raw SQL writes: no
    triggers, no catch-up, no broadcast.
  - **`explainSql(sql)`**, **`schemaSql(tables)`** (the exact DDL, with enum values noted) and
    **`Database.Row<Table>`** (the storage shape, for `exec<Row>()`).
  - **Table-level `indexes` option**: multi-column, enum, partial (`where`) and unique indexes.
  - **Search**: `.keyword()` for ids, keys, codes and URLs (matched whole, never split into
    words); `.searchable({ weight, max_tokens, text })`; default typo tolerance scaled by word
    length; plural/singular matching; exact > plural > prefix > typo weighting; capped prefix and
    typo expansion; proximity re-ranking of the top 100; `highlight` snippets with match offsets;
    `searchReport()` with per-field size and warnings.

  Breaking:

  - Objects, arrays, vectors, geopoints and file references get a JSON text column of their own
    instead of sharing the `json` overflow column. Old rows move on the first wake, before any
    request, when the blobs total under 128 MB; bigger databases move in alarm slices, with
    library reads falling back meanwhile. Raw SQL reading `json_extract(json, '$.field')` must read
    the column.
  - String primary keys (and `.searchable()` string foreign keys) index as exact-match `enum`, not
    tokenized text. Each database rebuilds its search index once and clients resync once; a `term`
    query no longer matches id fragments.
  - A raw write can't backdate `updated_at` below the table's sync clock (it gets a fresh one, so
    sync clients see it).
  - An update that changes nothing writes nothing (no new `updated_at`, no history, no broadcast).
  - A full-text string field named like an identifier (`*_id`, `*_ids`, `*_key`, `*_url`,
    `*_hash`, `*_token`, `*_at`) throws at table definition: use `.keyword()`, `.carried()`, or
    `.searchable({ text: true })`. `datetime`/`date`/`time`/`uuid`/`url` strings index as keywords.
  - Ranking changed (typos on by default, plurals, weighted expansions, proximity); a field value
    indexes its first 1,000 distinct words unless `max_tokens` says otherwise.
  - New search index tables (`search_entries`, `search_terms`, `search_documents`,
    `search_fields`); the old ones are dropped and every type rebuilds once on wake.
  - `transaction()` rejects operations of unknown shape instead of skipping them.
  - `ScopedDatabase` gains `exec`; `DatabaseServer` extends `SqlDatabase`.

  Fixes: `.indexable({ unique: true })` emitted invalid SQL; cascaded child rows stayed in search
  and never synced; updates rewrote every column (now only changed ones, 8 → 3 billed rows for a
  plain update, 8 → 0 for a no-op) and every search row (now skipped when nothing indexed
  changed); editing a long text field rewrote all of its postings (1,489 rows to add one word to
  a 2,000-word body, now 3); a short prefix scored every posting of every completion (42 ms for
  `sen` over 5,000 notes, now 10 ms); a new `NOT NULL` boolean column defaulted to `''`.

### Minor Changes

- 8fbf08d: Auto-embedding from schema (DS-05)

  `schema.vector(768).embedFrom(['title', 'summary'], { model?, debounce_ms? })` declares which
  fields a vector is built from, and `DatabaseServer` keeps it current on its own: a create/update
  that changes any source field enqueues a row into an internal `_embed_queue` (inside the write
  transaction — a rollback un-queues it), and a self-registered `'auto_embed'` alarm handler drains
  the queue later, debounced per row and batched one embedder call per model. The mutation never
  awaits an embedding.

  The one wiring step is `db.registerEmbedder((texts, model) => Promise<number[][]>)` — typically a
  thin wrapper over Workers AI. Without one the queue accumulates and waits (a single warning is
  logged); registering one picks it back up.

  The regenerated vector is written **quietly**: no `updated_at` bump (so no sync churn for a value
  the wire strips anyway), no change-log row (768 floats per regeneration would bloat forever-kept
  histories), no broadcast — but the search index is refreshed in the same transaction, so vector
  queries see the new vector immediately. An embedder failure retries with exponential backoff (8
  attempts, then dropped and logged) and never loses the write that queued it. When `.embedFrom()`
  first appears on a table — or its source fields, model or dimensions change — every existing row
  is re-enqueued on the next boot, which is the backfill.

  Validation runs at server boot rather than in `table()`: only the server acts on the declaration,
  and the table builder runs on every client boot, where the checks would be dead bytes on the boot
  chunk. Source fields must be top-level string/number/boolean/enum/array fields of the same table.

  Review round: source text is capped at `max_chars` (default 2000 — roughly bge-base's 512-token
  window of English; order fields densest-first) and the cap is part of the config signature; a row
  that has failed three shared batches retries alone, so one poisoned text cannot walk 19 innocent
  rows to the drop ceiling; a non-finite (NaN/Infinity) embedder answer is refused like a
  wrong-length one; removing every `.embedFrom()` clears the stored backfill signatures and drops
  the orphaned queue, so an identical declaration returning later backfills again; and
  `historyPayload` strips vector fields outright (marker-less, unlike blobs — ~10-15KB of derived
  floats per deleted row in forever-kept logs, and a reverted delete re-embeds through the queue).

- 8fbf08d: Configurable hybrid fusion weights (DS-08)

  `vector.weight` — the vector share of a hybrid query's fused score, `0..1` — is now part of the
  public query surface: `{ term, vector: { value, field, similarity?, weight? } }`. Text gets the
  complement (`1 - weight`), the default stays the previous fixed `0.5 / 0.5`, and the value rides
  inside the existing `vector` JSON URL param, so encode/decode and the client→server routing carry
  it unchanged.

  The weight affects the ranking monotonically over max-normalized score sets, and the endpoints
  short-circuit rather than fuse: `0` returns exactly the pure-text result — membership and order,
  with no vector-only documents admitted at score 0 — and `1` exactly the pure-vector one. Anything
  outside `0..1` (or not a finite number) is a 400 `invalid_vector_weight`, validated on every query
  shape — vector-only included, where fusion would never read it. Server driver and memory reference
  agree byte-for-byte; golden fixtures cover both endpoints, two intermediate weights and the error.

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

- Updated dependencies [8d69525]
  - @delightstack/utilities@1.2.2

## 2.6.0

### Minor Changes

- 74b702f: `DatabaseClient` catches up after its live channel drops. Changes made while the websocket was down never arrived, and only a page reload synced them. The new optional `onReconnect` hook in `DatabaseClientHooks` (supplied by `@delightstack/websocket`'s `databaseHooks()`) runs a catch-up sync from the stored cursor every time the channel comes back.

  `db.list()` takes a third argument, `{ debounce }`, the quiet window (ms) a reactive query waits before re-running. The default stays 150ms, which suits typing. Pass `0` for queries keyed by an id the user steps through (a thread or record viewer), so each step answers immediately instead of waiting out the window.

## 2.5.1

### Patch Changes

- Updated dependencies [2721e99]
  - @delightstack/utilities@1.2.1

## 2.5.0

### Minor Changes

- 51e8b8e: `.serverOnly()` — index a field in the Durable Object without shipping it to every client.

  `.searchable()` put a field in the sparse sync payload and therefore in both indices, so there was no way to make a large field searchable on the server without also copying it to every device. A full document body is the case that forces the issue: you want term search across every body, and you emphatically do not want every body in every client's IndexedDB.

  The field tiers were already two independent questions — does the value reach the client, is it indexed — with three of the four corners filled. This fills the last one, and it is the mirror image of `.carried()`: carried means the client gets the value and the index does not, server-only means the index gets it and the client does not.

  | Tier                         | Synced | Indexed     |
  | ---------------------------- | ------ | ----------- |
  | `.searchable()`              | yes    | both sides  |
  | `.carried()`                 | yes    | no          |
  | `.searchable().serverOnly()` | no     | server only |
  | default                      | no     | no          |

  ```typescript
  body: schema.string().searchable().serverOnly(),
  ```

  Order does not matter. On its own `.serverOnly()` would describe a field that is neither synced nor indexed — the default tier — so it throws when the table is built, as does combining it with `.carried()` (the opposite tier) or `.sortable()` (the client index cannot order by a value it never receives).

  The value is held back from the _wire_, not from the database — `db.get()` and any `sparse: false` read still return it. One list drives one strip, sharing the path vector fields already took out of the sync payload for the same reason: indexed where it lives, too heavy to copy everywhere.

  `SearchEntity` types the field as absent, so reading it off a synced document is a compile error rather than a silent `any`; the full `Entity` type still has it. It is typed absent by intersection rather than removed with `Omit`, because the indexed-document type carries an open index signature — it deliberately admits dot-notation child paths — so subtracting a key does nothing there while intersecting one still narrows it.

  A query naming such a field in `where`, `order`, `facets`, `boost`, `fields` or `distinct_on` routes to the server, as `vector` and `sparse: false` queries already do; `source: 'client'` on one is a 400 naming the field. A bare `term` search is deliberately not redirected — its default `fields: '*'` means "everything indexed here", and on the client that is legitimately a subset, which is coverage-based routing working rather than a query that cannot be answered.

  There is no client-only counterpart. `index_schema` is a single object and the server indexes whatever it stores, so a client-only tier would require a second, divergent schema; a value only the client needs is `.carried()`.

## 2.4.0

### Minor Changes

- e77bd9d: Durable offline mutation queue, and `{ op_id }` idempotent writes.

  Until now a `DatabaseClient` write was optimistic but not durable: applied locally, POSTed, rolled back if the request failed. Close the tab mid-flight and the write is gone — which is the wrong trade for a local-first app, where "I edited this on a plane" has to survive a reload.

  `offline: true` on the client config makes every mutation durable. It is assigned a client-generated `op_id`, applied to the local index, and appended to an `outbox` IndexedDB store **before** any network attempt. The queue drains in `seq` order, one request at a time, on reconnect, on app foreground, after a successful mutation, and on a 30-second tick, with exponential backoff and jitter capped at 30 seconds. `db.pending_count`, `db.failed` and `db.sync_state` mirror it reactively; `db.retryFailed(op_id)` and `db.discardFailed(op_id)` resolve what the new `onMutationFailed` hook reports.

  `seq` is the object store's own key generator, which IndexedDB persists per store and never rewinds. That is the whole reason ordering survives a worker restart — a counter derived from `Date.now()` would not, and a client clock must never order anything anyway.

  **Idempotency is enforced on the server, because that is the only place it can be.** `create`, `update`, `delete` and `transaction` take an `{ op_id }` write option. The first write carrying an id is applied and recorded in a new internal `_op_log`; every later write carrying it returns the original result without touching a row. The log row commits in the same transaction as the write, so a write that _threw_ records nothing and a genuine retry still applies. Retention is seven days, swept by a registered alarm; `db.appliedOperation(op_id)` reads the record back. `batch()` refuses an `op_id` outright — its callback's return value is arbitrary, and dedupe that hands back the wrong thing is worse than no dedupe.

  Two consequences of that log are deliberate rather than incidental. A replayed `delete` is a **no-op instead of a 404** — the row is gone because this operation removed it, and re-raising "not found" would turn a successful drain into a permanent failure. And `blob()` columns are recorded as the `__blob_omitted` marker rather than their bytes, on exactly the reasoning the change log already uses: a `Uint8Array` has no lossless JSON form, and the expanded one would push a single-megabyte blob past the Durable Object's 2 MB per-value ceiling. `file()` references are small descriptors and are recorded verbatim.

  **An offline create needs its id up front**, because the edits queued behind it already name the row. So `db.create()` now takes `{ preserve_id: true }` (the option `transaction()`'s create operation already had), the SvelteKit handler honours a string primary key supplied in the request body, and the client mints one with `generateTimestampID()`. A table with a numeric primary key cannot be created offline and says so (`offline_create_unsupported`, 400) rather than handing back a row whose identity changes on landing.

  **Failure handling had to pick a side.** A retryable failure stops the whole queue: everything behind the failed row may depend on it, and while offline nothing else would succeed either. A 4xx does not — the server reached a verdict, so the row moves to a `failed` store and the queue keeps draining, _except_ for later mutations on the same row, which fail alongside it with `reason: 'dependency_failed'`. Applying an update whose create was rejected writes against a state that never existed; blocking the entire queue behind one rejected title change is the other kind of wrong. `retryFailed` re-enters at the back of the queue — the original `seq` was consumed when the row left — while keeping its `op_id`, so the server still applies it exactly once.

  **A sync pull no longer erases queued work.** The server's answer predates anything still in the outbox, so committing a sync page verbatim made an offline edit flicker away and come back (and a deleted row reappear). Pending mutations are now layered back over every synced page before subscribers are notified, and a websocket echo for a row with queued changes is ignored, because it is stale by construction.

  The backoff clock, timer and jitter source are injectable, so the 30-second cap is proved by a test that runs in milliseconds instead of one that sleeps.

  `ExtraStoreDefinition` gained `auto_increment` for the outbox store; the worker's existing store-presence check upgrades pre-existing databases automatically, so nothing needs migrating.

## 2.3.0

### Minor Changes

- 1987750: Add a per-table change log with operation-level undo, actor attribution on every write, binary/file column types, and a file deletion queue.

  **Change log / history.** Opt a table in with `Database.table(name, fn, { history: true, history_retention_days })`. Every `create`/`update`/`delete` on that table appends a row to a shared `_change_log` table: a create records the full entity as `patch`, an update records only the fields whose value actually changed plus their previous values, and a delete records the full entity as `previous`. `updated_at` is excluded from update diffs and a no-op update writes nothing, so the log only ever contains changes someone made. Rows are written inside the entity's write transaction, so a rolled-back write leaves no history behind. Read it with `db.history(table, id, { limit, before })` (newest first) and `db.changesSince(timestamp, { limit, table })` (oldest first); undo one change with `db.revert(change_id)`, which deletes a create, restores the previous values of an update, and recreates a delete with its original id and `created_at` — recording its own change entry as it goes. Retention defaults to 365 days (`0` keeps forever) and is swept in bounded batches on the Durable Object's alarm. A database where no table opts in never creates the table, and the read APIs throw a `DelightError` with code `history_disabled`.

  **Operations — grouped undo.** Row-level undo is rarely what anyone wants: "undo that import", "undo that bulk retag", "undo what the agent just did" are operations spanning thousands of rows, and nothing else in the log can reconstruct which rows belonged together (timestamps and actor both group too much). Every write now also takes an optional `{ operation }` id, recorded in a new nullable `operation_id` column on `_change_log` (with an `(operation_id, created_at)` index) and threaded exactly like `actor` — so a bare-`db` write inside a scoped `batch()` inherits it, and `db.operation_id` reports the running one. Read one with `db.operationChanges(id)` (oldest first — an operation is read as a story) and undo it with `db.revertOperation(id)`, which returns how many changes it reverted. Three things distinguish `revertOperation` from a `revert()` loop: it walks the operation **newest-first** (an operation that creates a row then updates it must undo the update before the create, or the update's revert hits a row that no longer exists); the whole walk runs inside `batch()`, so one failure rolls back every revert in the run rather than leaving a half-undone import; and the reverts are themselves recorded under a **new** operation id, so the undo is revertible as a unit — pass `{ operation }` to choose that id, since the return value is a count. An unknown or blank operation id throws `operation_not_found` (404); more than 5,000 changes throws `operation_too_large` (413), because the atomicity comes from one Durable Object transaction and that has a CPU budget. `changesSince()` gains a matching `operation` narrowing alongside `table`, and `scoped(db, actor, operation)` takes it as a third argument.

  **Actor attribution.** `create`, `update`, `delete`, `transaction`, `batch` and `revert` all take an optional trailing `{ actor }`, recorded on every change-log row the write produces. `scoped(db, actor, operation?)` (exported from `@delightstack/database/worker`) returns a handle that applies one actor (and optionally one operation id) to a run of writes, including writes made through the bare `db` inside its `batch()`. An unset, empty or whitespace-only actor becomes `DEFAULT_ACTOR` — `'system'`. `scoped()` is a free function rather than a `db.as()` method: a method returning `ScopedDatabase<Config>` would make `DatabaseServer` invariant in its config type parameter, breaking any consumer that widens or narrows one. Note that the actor does not yet reach `createDatabaseHandle()`'s lifecycle hooks, and `DatabaseClient` has no actor of its own. Each field of a write scope inherits independently, so passing `{ operation }` alone inside a `scoped()` run keeps the surrounding actor rather than silently re-attributing the write to `'system'`.

  **Binary column types.** `schema.blob({ max_bytes })` stores raw bytes in a SQLite `BLOB` column, validated on every write and rejected with a `DelightError` when oversized; blobs are never tokenized, never in the search index, and never in a `sync()` payload. `schema.file({ store })` stores a `{ key, size, mime, sha256?, name? }` descriptor of an object living in an external store, with `resolveFile(reference, store)` to read the bytes back — structurally typed against `{ get(key) }`, so an R2 bucket, an S3 wrapper or a directory shim all satisfy it. `transaction()`'s create op also gains `preserve_id`, which keeps the id and `created_at` from the supplied data instead of generating fresh ones — the primitive behind reverting a delete, and useful for imports and restores. Inserting onto an id that is still live throws a `DelightError` (`entity_exists`, 409) rather than a raw SQLite constraint error.

  **A third field tier: carried, not indexed.** `.searchable()` has always meant both "sync this to the client" and "index it"; there was no way to ask for one without the other. `.carried()` now marks a field as synced but never tokenized — it gets no entry in `index_schema`, joins neither `searchable_fields` nor `sortable_fields`, and is rejected in `where`, `order` and a search's `fields` list, as a compile error in a typed schema and a `DelightError` (`carried_field_not_queryable`) at runtime. Use it for anything a client renders but nobody searches: a rendered HTML body, a layout config, a media descriptor. Be aware of what the tier costs: a carried field ships to every client on every change to the row and is stored in each one's IndexedDB, so a multi-megabyte carried value bloats both the sync payload and the client cache in proportion. It is available on every field type except `blob()`, and is mutually exclusive with `.searchable()`/`.sortable()`. A `schema.file()` reference is carried by default, since its purpose is to let a client build a URL; pass `carried: false` for a reference that should stay server-side.

  **Blob columns and `revert()`.** Blob bytes are never recorded — `JSON.stringify` of a `Uint8Array` costs roughly five bytes per byte, which would make the log larger than the table and exceed the Durable Object's 2MB per-value limit. Instead each omitted column is recorded as a `{ __blob_omitted: true }` marker, so `revert()` can tell "bytes we did not keep" from "column was empty". Reverting a change that would drop blob data throws a `DelightError` (`blob_not_recoverable`, 409) naming the columns rather than restoring a quietly incomplete row; pass `{ without_blobs: true }` to restore everything else and leave them unset, which still fails when the column is required.

  **File deletion queue.** Deleting a row deletes its reference, not its object, and the application cannot clean up the orphan unaided: by the time it sees the row is gone, the key went with it. The database is the only component that knows both when a row died and what key it held, inside the write transaction — so it now records that. A `_file_gc` table is bootstrapped (like `_change_log`, only when at least one table actually has a `file()` column) and a row is enqueued when a row holding a reference is **deleted**, or an **update** replaces a reference with one whose `key` differs. Nothing is enqueued on create, on an update that changes only `mime`/`name`/`metadata` (same object, better description), or on one that changes only `store` (a migration record, not an orphaning). The `store` recorded is the reference's own if it has one, else the field's default. Drain it with `db.pendingFileDeletions({ limit })` (oldest first, default 100, max 1000) and `db.releaseFileDeletion(id)` / `db.releaseFileDeletions(ids)` — delete first, release second, so a crash re-delivers rather than losing the key. Reference counting is deliberately **not** implemented and no `LIKE`-based scan ships: references live in the internal `json` overflow column, so finding other holders of a key would mean scanning every row of every table with a file column — expensive on storage billed per row read, and wrong besides (`LIKE '%key%'` matches keys that merely contain each other). The queue therefore reports _intent, not safety_: an application that content-addresses its keys MUST check for remaining references itself before deleting.

  **Per-row `store` and open `metadata` on `FileReference`.** `store` was schema-level only, which pinned every row in a column to one bucket forever and blocked bucket migrations, hot/cold tiering and per-tenant buckets. A reference may now carry its own `store`, so the effective store is `reference.store ?? field default`; `file_fields[name].store` is documented as the default, and `resolveFile()` keeps its signature but tells the reader to pick the binding from the effective store. A reference may also carry `metadata: Record<string, string>` — the escape hatch for app-specific bits (page count, duration, EXIF date, encoding) that stops the descriptor growing a new optional field per application. Values are strings only, rejecting nested objects, arrays, numbers and `null` with a message naming the key, mirroring how S3/R2 object metadata works. It lives on the reference rather than in sibling columns because it then moves **atomically** with the file: replacing the object replaces its description in one write, so there is no window in which the row claims a 12-page PDF while `key` already points at the 40-page one.

### Patch Changes

- 03ae5c9: Fix two ways the reactive list handle could go permanently stale or empty.

  **Zombie handle after a template-branch swap.** `db.list()`'s handle created its `$effect.root()` from inside `createSubscriber`'s start callback, which Svelte runs inside a render effect owned by whichever effect FIRST read the handle — typically a transient `{#if}`/`{#key}` branch in the consuming component. Svelte parented the root to that branch. If a dependency of the handle's reactive query changed (clearing the root's CLEAN flag as `Batch.schedule()` climbed the parent chain) in the same window that the branch was destroyed, the root was spared by orphaning (`parent = null`) while the queued traversal still started from the old ancestor — so nothing ever restored the flag. Every later schedule then hit the non-CLEAN root and took the "already dirty, bail" early exit: the reactive-query effect and the query watcher never ran again, no error was thrown, and `#stop` never fired because the replacement branch kept the subscriber count above zero. The handle served the same stale results forever. The start is now deferred to a microtask, so `$effect.root()` is created with no active effect and the root is parentless from birth — nothing can orphan it mid-schedule. A start-cycle token keeps start/stop paired: a subscribe immediately followed by an unsubscribe cancels the pending start rather than reviving a torn-down handle. `db.get()`'s `EntityHandle` had the identical exposure (its version-watch effect lived in a root born the same way) and gets the same deferral; its `live` getter counts the pending-start window so the client's cache eviction still never drops a subscribed handle.

  **Queries racing the client's `init()`.** The worker proxy exists as soon as the worker module loads, which is well before `init()` has registered the tables with it, so a query that landed in that window was rejected with `Unknown entity type` — the handle caught it, went to `status: 'error'`, and rendered an empty list at boot with nothing to retry it. `init()` now exposes its promise to the handles, and the subscribe, push and one-shot query paths — `db.get()`'s fetch path included — await it before touching the worker. There is nothing to await when `init()` was never called (SSR, or a fetch-only client), so the `/api/<entity>` fetch path is unaffected and cannot deadlock; a failed `init()` also lets the query through, so the real error surfaces instead of a hang.

- Updated dependencies [a3e0a38]
  - @delightstack/utilities@1.2.0

## 2.2.5

### Patch Changes

- 538b8e7: Fix the reactive list handle permanently serving a stale query. `db.list(entity, () => query)` subscribed with the constructor-time query snapshot while the query watcher `$effect` skipped its first run — so a query-function value that changed between handle construction and the first effect flush (e.g. a `where` built from another query's results, or props set during mount) was swallowed permanently: the worker subscription kept answering the stale query forever, and server-routed entities (which get no local-write notifications) never re-queried at all. The watcher now compares against the query actually sent (subscribe, subscription update, or one-shot run), records it synchronously before subscribing, and re-pushes after subscribe resolves if the query moved in flight.

## 2.2.4

### Patch Changes

- 5ba5968: New `searchRebuildInConstructor()` override (default `true`) lets heavy deployments keep the Durable Object constructor O(1): rebuild slices and legacy-teardown chunks then run only in alarm invocations.

  With inline work, a single unit of migration work that exceeds the CPU limit kills every wake of the object — requests included — and no deploy can recover it, because the constructor re-runs the same doomed work first. With `searchRebuildInConstructor()` returning `false`, the constructor only records pending work and arms the alarm; an over-budget unit then kills an alarm attempt (retried, harmless to requests) while the object keeps serving.

  Migration progress is also observable now: each cold wake logs its outstanding work (`bootstrap: pending rebuilds [...], legacy tables present/gone`), every rebuild batch logs its entity type and cursor BEFORE its transaction (a batch that dies from the CPU limit otherwise leaves no trace of which rows are the poison), and teardown chunks log before deleting.

- 1c7c095: The legacy `search_journal` teardown batch default drops from 5000 to 500 rows per invocation.

  5000 assumed plain rows; journal entries carry multi-KB msgpack sparse-doc blobs, and a production Durable Object measured ~6.5ms per deleted row — a single 5000-row chunk burned the entire 30s CPU budget and reset the object before the chunk's own log line printed. 500 keeps a chunk around ~3s worst case. Override `legacyJournalDropBatch()` to tune it per deployment.

## 2.2.3

### Patch Changes

- fe9d902: The legacy `search_index`/`search_journal` teardown after a completed migration is now chunked, fixing a CPU-limit wedge on large journals.

  DO SQLite executes `DROP TABLE` (like every large delete) row by row. The legacy journal holds one msgpack row per document, so on a big corpus the single-transaction drop that runs right after the last rebuild finalizes could exceed the Durable Object CPU limit — and then retry identically on every wake, forever, taking the object down just as its migration completed. The teardown now empties the journal in bounded chunks (default 5000 rows per invocation, overridable via `legacyJournalDropBatch()`), continued by the same self-re-arming alarm as the chunked rebuild, and only runs the now-cheap `DROP`s once the final chunk fits.

## 2.2.2

### Patch Changes

- b0708c9: `scheduleRebuildAlarm` now arms the Durable Object alarm unconditionally, fixing a wedge where a deferred search rebuild never continued.

  The old guard skipped `setAlarm` when `getAlarm()` returned a time at or before now, assuming such an alarm was about to fire. But after workerd abandons a crash-looping alarm, `getAlarm()` keeps returning that stale past timestamp even though nothing will ever fire — so the guard skipped re-arming forever, and a deferred rebuild could only advance one constructor slice per cold start. Since the rebuild never finalized, `config_version` never bumped and clients were never told to resync. Re-setting the alarm is idempotent, revives an abandoned alarm, and only ever moves a real future alarm earlier — an early fire is benign for well-behaved handlers.

  If your subclass schedules its own alarms with a `getAlarm()` comparison, add a `current <= Date.now()` re-arm clause for the same reason.

## 2.2.1

### Patch Changes

- a4de607: The chunked search rebuild's row budget is now shared across all pending entity types per invocation, instead of granting each type its own full slice.

  With five types pending after an upgrade, the per-type cap multiplied one wake's rebuild work by five — enough to blow the Durable Object CPU limit all over again on heavy corpora, which is exactly what the cap exists to prevent. `runRebuild` now reports how many rows it processed, and both the constructor bootstrap and each alarm tick spend a single `searchRebuildRowsPerSlice()` budget across types in order; a type left unfunded stays pending and is picked up as earlier types finish. A schema-changed type still gets its `beginRebuild` (clear + cursor) even with no budget left, so a stale index is never served as if it matched the new schema.

## 2.2.0

### Minor Changes

- f23eed0: Generated SQL now double-quotes every consumer-declared identifier, so reserved words work as table and column names.

  `sanitize()` has always stripped table/column/index names to `[a-z0-9_]` as an injection guard, but the names were then interpolated **unquoted** — which meant a table named `transaction` or a column named `order` produced a syntax error at the very first statement, `CREATE TABLE transaction (...)`, and the Durable Object never finished booting. Sanitizing is not the same as being valid: a bare reserved word is a legal identifier only in quotes.

  A `quote()` helper (sanitize + `"..."`) now wraps identifiers at every generated-SQL site in `db.server.ts`: `CREATE TABLE`, `ALTER TABLE ... ADD COLUMN`, `CREATE INDEX` / `DROP INDEX` (name, table and each indexed column), the `get`/`exists` reads, the `INSERT`/`UPDATE`/`DELETE` builders and their column lists, the foreign-key expansion lookups, and the FK-derived cascade's `SELECT`/`UPDATE`. `destroy()` also quotes the table names it reads back out of `sqlite_schema`, which had the same failure. The search subsystem already quoted throughout and is unchanged.

  Column definitions built in `schema/table.ts` are covered too: a `foreignKey()` field emits `REFERENCES "<table>"("<column>")`. This was the last unquoted site, and it failed the same way as the rest — a `CREATE TABLE` naming a reserved-word parent table was a syntax error even though the table's own name was quoted. Both names are already validated to `[a-zA-Z0-9_]` at that point, so the quotes need no escaping.

  Sanitizing still happens first and is unchanged, so this is behavior-neutral for ordinary names — only the emitted SQL text differs. Names compared against `sqlite_schema` or `PRAGMA table_info` output stay unquoted, since SQLite reports them that way.

- c46dd5f: `db.list(type, { sparse: false })` is now typed with full entities.

  A `sparse: false` query has always been answered with complete rows — the client routes it to the server, which reads the entity table rather than the search projection. The types never said so: `ListHandle.hits`, `.items` and `load()` all claimed `Database.SearchEntity<T>` (searchable fields only), so any consumer that queried `sparse: false` to read a non-searchable field had to cast it away. The narrowing is now in the type: `db.list` infers the query type and resolves the document shape through `ListDocument<T, Q>` — `Database.Entity<T>` when the query carries `sparse: false`, `Database.SearchEntity<T>` otherwise.

  Only a **literal** `false` narrows. An object literal, an `as const` query and the function form (`db.list('post', () => ({ sparse: false }))`) all infer it; a query held in a `Database.SearchQuery` variable widens `sparse` to `boolean` and keeps the sparse type, which is the safe direction — the type can never over-promise fields the projection might not carry.

  `SearchHit` and `SearchResult` take a second, defaulted generic (`SearchHit<T, Doc = Database.SearchEntity<T>>`), so existing `SearchResult<typeof POST>` annotations keep exactly their old meaning and compile unchanged. **Pedantically breaking:** code that explicitly annotated the result of a `sparse: false` query as `SearchResult<T>` / `SearchEntity<T>` now sees the wider entity type on one side of that assignment — the annotation still compiles, but the casts it was written to justify are now unnecessary. Runtime behavior is untouched; this release changes types only.

### Patch Changes

- 7b6f516: The first-wake search rebuild is now resumable and chunked across wakes, so a large corpus can no longer wedge a Durable Object in a CPU-limit reset loop.

  Previously `bootstrapSearch()` ran the entire rebuild (re-derive + re-index every entity row) synchronously in the constructor. On a corpus big enough to exceed the Durable Object 30s CPU limit, workerd killed and reset the object — and because the schema signature was only persisted _after_ a completed rebuild, the next wake started over from row one. Every wake died the same way, taking every RPC (and the app on top of it) down with it, forever.

  Now each rebuild persists a per-entity cursor (last primary key, window bounds, config-bump flag) in the state row, checkpointed inside each 200-row batch transaction. A wake advances the rebuild by at most `searchRebuildRowsPerSlice()` rows (default 1000 — a row cap rather than a wall-clock budget, because workerd freezes `Date.now()` during synchronous execution), then defers the rest to a self-re-arming alarm (registered as the `search_rebuild` handler). A killed or deferred wake resumes at the last committed batch instead of restarting. The legacy `search_index`/`search_journal` drop and the `config_version` bump both wait until the rebuild actually finishes, so mid-rebuild clients keep their old corpus and resync exactly once at the end.

  Heads-up for subclasses that override `alarm()`: call `await super.alarm()` (or run the registered handlers yourself), or a deferred rebuild never continues.

## 2.1.0

### Minor Changes

- 738c56e: Per-entity sync gating, and a sign-out that can take sibling databases with it.

  **`hooks[entity].beforeSync` — sync is no longer all-or-nothing.** The sync endpoint returns the sparse (searchable) fields of every entity type, and `beforeList` has never applied to it: an entity with per-user visibility could only be protected by rejecting the whole request or opting the type out client-side with `search_mode: 'server'` (which the client, not the server, decides). The new per-entity hook denies one type and lets the rest of the request through — throw from it and that type is stripped from the query forwarded to `db.sync()` and comes back marked `denied: true`.

  The gate cannot be walked around by shaping the request: an omitted `entity` map means "sync everything", so the handler expands it to the configured types _before_ running the hooks rather than after. Entity types the app never configured are no longer forwarded to the database at all.

  **New response flag: `entity[type].denied`.** A sibling of the existing `deferred`, with the same minimal count-only shape (empty `created`/`updated`/`deleted`, zeroed window) and the opposite lifetime. `deferred` is a size decision, re-probed cheaply on every sync run so it clears by itself; `denied` is a permission decision, and re-asking earns the same answer. The client therefore drops a denied type from every later sync request for the session, routes its queries to the server (`mode: 'server'`, overriding both a forced `search_mode: 'client'` and a per-query `source: 'client'` — the refusal arrives at runtime, long after the query was written, so it is not treated as a caller error), and persists the decision in `sync_meta` so a reload does not re-attempt the backfill. `db.signOut()` wipes that record along with everything else, so a fresh sign-in re-asks.

  **Denial is treated as a revocation, not just a stop-sending.** The first `denied` result for a type purges what was already mirrored — its indexed documents _and_ its cached entity rows — because documents synced before the refusal are exactly what the permission was protecting; leaving them searchable on disk would make the hook a gate on future pages only. The type's sync window is reset to "never synced" at the same time, so a later re-grant backfills from scratch instead of resuming a cursor over documents nothing kept. Only the transition purges (both operations are single ranged deletes, and a reload restores the flag before the first request, so it never repeats).

  From then on the type accepts no local writes: an optimistic create/update, a websocket-pushed change, a local patch, and a `get()`'s fetch-and-cache all skip the index and the entity cache for a denied type — `get()` still answers it, straight from the server, it just leaves nothing behind. **Removals are deliberately not gated**: deleting a stale row out of a revoked mirror is always the right move, so the delete paths keep working.

  **`db.signOut({ databases })` reaches other scopes' data.** Sign-out only ever wiped the current `db_name`. An app that scopes `db_name` per org — the documented pattern — left every other org's mirror (entity cache, sync cursors, search postings) on disk. Pass `databases` as an array of names, or as a predicate run over `indexedDB.databases()`, and those are deleted too. Calling `signOut()` with no argument behaves exactly as before.

  Sibling deletes run after the current database's wipe (the freeze must not wait on them) and are best-effort: `deleteDatabase()` blocks indefinitely while another tab holds a connection, and that tab has no reason to let go — it is not the one signing out. Each delete is therefore bounded by a 2s timeout and its failure swallowed. A blocked sibling is a leftover database, never a failed sign-out. Where `indexedDB.databases()` is unavailable the predicate form has nothing to enumerate and only the current database is wiped.

## 2.0.0

### Major Changes

- d1b53f6: Client search is now IndexedDB-backed, and synced entities no longer carry vector fields.

  **The client index moved into IndexedDB.** The worker no longer builds an in-memory index, serializes it to a `search_index` blob and reloads it on boot. Search runs against real postings stores (`postings`/`tokens`/`docs`/`field_stats`) in the same IndexedDB database as the entity cache, through the same engine core the server uses. Consequences:

  - **No memory ceiling and no rebuild-on-load.** A synced window may be far larger than the old 5000-document limit, and opening a tab no longer deserializes an index before search works.
  - **Index writes are transactional.** Each sync page commits its documents, the entity-cache rows a delete invalidates, and the sync cursor that accounts for them in **one** IndexedDB transaction — so the synced window can never claim documents the index does not have. The old doubling save schedule (persist after page 1, 2, 4, 8…) is gone.
  - **The legacy `search_index` object store is deleted** on the first upgrade after this release. The index rebuilds from the ordinary sync path.
  - **Client and server results now come from one implementation.** Ordering, tie-breaks, tolerance, `threshold`, facets and `distinct_on` are the frozen spec on both sides, and the golden fixtures are replayed against the client driver.

  **Synced entities stop exposing vector fields.** Sync ships the server's sparse document _minus_ its `vector[...]` fields. Vector search is server-only, so the client never needed embeddings — but this is observable: an app reading `entity.embedding` off a _synced_ (sparse) document will now find it absent. Fetching the entity directly is unaffected.

  **The 5000-document auto-switch is replaced by coverage-based routing.** Where a query is answered is now decided per query, in this order:

  1. Any query carrying `vector` (including hybrid) goes to the server unconditionally — no embeddings exist on the client.
  2. Otherwise the client answers only when its synced window covers the whole table; until the backfill completes, the server answers, because it has the full corpus and the correct global relevance statistics. `entities[type].search_mode: 'client'` opts in regardless (a deliberate partial-corpus answer); `'server'` opts out of local search and local syncing entirely.
  3. `default_threshold` / `entities[type].threshold` still force the server above a local document count, but are **deprecated** and unset by default — they existed to defend a memory ceiling that no longer exists. They are removed in the next major.

  `getSearchMode()` therefore reports a live routing decision rather than a stored mode: an entity type reports `'server'` while its window is filling and flips to `'client'` when the backfill completes.

  **Documents are indexed as the server projected them.** The worker no longer re-derives its own projection of a synced document (the old projection dropped values whose runtime type did not match the schema, to avoid the old engine throwing mid-page on an insert). A synced document is indexed verbatim; a document that originates locally — a create/update response, a websocket event carrying a full entity, a local patch — is reshaped exactly the way the server's `toSparse` does (declared searchable paths only, nulls omitted) and is overwritten by the server echo. Nothing in the write path can throw on a malformed value, so the class of bug where one bad document dropped the tail of a sync page cannot recur.

- 6ff9e97: Orama is gone: the built-in SQLite search engine is the only engine.

  `@orama/orama` and `@msgpack/msgpack` are removed from the package's dependencies. Every table is now indexed by the SQLite driver that landed alongside it — postings written inside the same transaction as the entity row, no in-memory index, no msgpack snapshot, no write-ahead journal, no cold-start replay.

  **Your Durable Objects migrate themselves, once.** On the first wake after upgrading, each table:

  1. moves its sync metadata off the legacy `search_index` row — deletion tombstones into `search_tombstones`, `config_version` / `first_updated_at` / `last_updated_at` into `search_state`;
  2. rebuilds its search rows from its entity rows (one full table scan, batched, and it backfills the `$derived` sub-object that FK-derived search fields now live in);
  3. bumps its `config_version`, so **every client discards its local index and resyncs once**;
  4. drops the `search_index` and `search_journal` tables.

  The sequence is idempotent and never drops the legacy tables before the metadata migration and rebuild have succeeded — a wake that fails part way through simply retries on the next one. From then on a wake does **zero** search work: no search table is read or written on boot.

  **Breaking changes**

  - **The per-table `search_engine` option is removed.** It was introduced in this same unreleased major as a temporary opt-in; delete `{ search_engine: 'native' }` from any `Database.table(...)` call — the third `options` argument no longer exists.
  - **`table.config.orama` is now `table.config.index_schema`**, and it is the flat search schema itself rather than `{ schema, sort, components }`. The Orama-only `sort` (`IndexSorterConfig`, also removed from the public types) and `components.getDocumentIndexId` members are gone. The sync response's `entity[type].config` field carries the same shape, so a client on an older version of this package cannot read a newer server's config payload — deploy both sides together.
  - **`DatabaseServer.MAX_DELETE_TOMBSTONES` and `DatabaseServer.MAX_SEARCH_JOURNAL_ROWS` are removed.** Tombstone retention (still 10,000 per type, oldest half pruned with a `config_version` bump) is owned by the search store; there is no journal to bound.
  - `OramaType<T>` is renamed `IndexFieldType<T>`. `SearchSchema` keeps its name; `Database.SearchConfig` is removed.

  **Fixed along the way:** a search state row whose `first_updated_at` was still `0` (a table rebuilt while empty, or migrated from an index that had never been written) stayed pinned at `0` forever, which a descending-backfilling client reads as "you have reached the beginning" after its very first page. The first write to such a type now sets the lower window bound.

- 433c6a4: Own the search types and rename the search-query keys (first phase of the native search engine).

  **Type ownership.** `SearchQuery`, `SearchQueryResults`, `WhereCondition`, `FacetDefinition`, `FacetResult`, `SearchableType` and the hit shape are now declared by this package in `src/search/core/types.ts` instead of being re-exported Orama types. The published `.d.ts` output no longer references `@orama/orama` at all, so consumers stop inheriting Orama's type surface (and its future breaking changes). Import paths are unchanged — `Database.SearchQuery<Table>` and friends still come from the same barrels — and the new types are also exported directly from the package root.

  **Breaking query-key renames.** The query DSL now uses this package's own vocabulary (_fields_, matching `.searchable()` / `searchable_fields`) and its snake_case convention:

  | Old                      | New                                                             |
  | ------------------------ | --------------------------------------------------------------- |
  | `distinctOn`             | `distinct_on`                                                   |
  | `properties`             | `fields`                                                        |
  | `vector.property`        | `vector.field`                                                  |
  | `order[].key`            | `order[].field`                                                 |
  | `containsAll` (where op) | `contains_all`                                                  |
  | `containsAny` (where op) | `contains_any`                                                  |
  | `nin` (where op)         | `not_in`                                                        |
  | `q`                      | removed entirely — from the typed API **and** from the URL wire |

  `tolerance` is deliberately unchanged.

  **No legacy aliases — old spellings stop working.** There is deliberately _no_ read-alias layer: `decodeSearchQuery` reads only the new names and `normalizeWhere` only the new where operators. Old URLs therefore break — `?q=`, `?distinctOn=`, `?properties=`, a `vector` param carrying `property`, an `order` entry carrying `key`, and `containsAll`/`containsAny`/`nin` inside a `where` JSON param are all ignored (or rejected as unknown operators) rather than translated. Pagination cursors minted before this release can carry `q` and break the same way; re-issue the query. `encodeSearchQuery` emits only the new names, including the URL params `fields` (was `properties`) and `order` entries built from `field`.

  **Migration.** Rename the keys above in any typed query you build, and update any hard-coded or bookmarked search URLs (`q` → `term`, `distinctOn` → `distinct_on`, `properties` → `fields`).

  **New: a public `similarity` floor for vector search.** `vector` is now `{ value, field, similarity? }` — `similarity` is the inclusive minimum cosine similarity a document must reach (default `0.8`, applying to vector and hybrid queries). It was previously fixed at `0.8` with no way to change it through the typed API or a URL; because it lives _inside_ the `vector` object it travels in the existing `vector` JSON URL param, so no new URL param exists.

  **Docs.** The `threshold` docstring described semantics the key never had ("minimum relevance threshold"); it now documents the real behavior — `0` returns only documents matching every term token, `1` (the default) returns documents matching any token, and a fractional value returns all-token matches plus that top fraction of the partial matches. The README's settable `mode: 'vector'` example is also gone — the search mode has always been derived from whether `term`/`vector` are present.

  **Tokenizer: apostrophes fold instead of splitting.** An apostrophe (`'` or `’`) between two letters or digits is now removed before tokens are split, so `john's` indexes as `johns`, `it's` as `its`, and `o'brien` as `obrien` — no stray `s` token on every possessive, and the apostrophe-less spelling matches exactly. Apostrophes anywhere else (leading, trailing, isolated, doubled) remain ordinary separators. This changes which documents match terms containing apostrophes, and slightly shifts relevance ranking for corpora that contain them.

  **Tokenizer: five further rules (all behavior changes vs Orama).**

  - **Invisible format characters are stripped, not treated as separators.** Every `\p{Cf}` (soft hyphen, zero-width space/joiner/non-joiner, BOM, bidi controls) and Arabic tatweel `U+0640` folds to nothing before anything else, so a soft-hyphenated `data\u00ADbase` indexes as the single token `database` (Orama indexed `data` + `base`) and an elongated `مـــد` equals `مد`.
  - **`U+02BC` (modifier letter apostrophe) folds like `'` and `’`.** `johnʼs` now indexes as `johns`. Because `U+02BC` is a Unicode _letter_, it previously glued the possessive into one odd token; outside a word it is now an ordinary separator.
  - **camelCase words split, and the whole word is kept too.** `getUserData` indexes as `getuserdata`, `get`, `user`, `data`, and `HTTPServer` as `httpserver`, `http`, `server` — so both the literal spelling and each part are findable. Plain words are still emitted exactly once; a digit before a capital (`v2Beta`) is not a boundary.
  - **Dotted acronyms fold.** `U.S.A.` and `u.s.a` both index as `usa`, `e.g.` as `eg`. Only _single_ letters between dots qualify, so `example.com`, `3.14` and `u.s.army` are untouched.
  - **Numbers with internal separators are kept whole as well as split.** `3.14`, `1,000`, `2.5.1` and `555-1234` each emit the whole chunk plus their digit runs, so a decimal or a phone number is findable as itself (previously only `3` and `14` were indexed). A chunk containing a letter (`v2.5`) does not qualify.

  Together these change which documents match affected terms and shift relevance ranking on corpora containing camelCase identifiers, acronyms, decimals or soft hyphens. The query side runs the identical function, so both sides always agree.

  No other behavior changes beyond the renames.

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

### Minor Changes

- b53372b: Let `enum[]` fields be declared searchable through the schema builder.

  `schema.array(schema.enum([...])).searchable()` was silently a no-op: `ArrayFieldGenerator.searchable()` accepted only `string`/`number`/`boolean` item types, so an enum array never reached the index schema — even though the index-schema builder, the engine, the `where` DSL (`contains_all` / `contains_any`) and facets have always understood the `'enum[]'` type. Marking one searchable now emits `'enum[]'` in `config.index_schema` and adds the path to `config.searchable_fields`. Like every other array, the values still live in the row's internal `json` column — no SQLite column is added.

  An `enum[]` field is indexed as a list of exact tokens: it is filterable and facetable, but it never participates in full-text term matching (a term query cannot match a label value).

  **Type fix: searchable arrays now appear in the inferred search schema.** `Database.SearchSchema<Table>` dropped _every_ array field (the inference read the item's `type` one level too shallow and tested the wrong node for `.searchable()`), so `string[]`, `number[]`, `boolean[]` and `enum[]` fields were missing from the typed `where`/`facets`/`order` surfaces even though the runtime indexed them. They are now inferred correctly, which means previously-untyped filters on those fields become type-checked — an array field filtered with an operator that its type does not allow (for example anything other than `contains_all` / `contains_any` on an `enum[]`) is now a type error.

### Patch Changes

- Updated dependencies [d86752e]
  - @delightstack/utilities@1.1.0

## 1.1.0

### Minor Changes

- 2562f06: Search-index persistence moves from "full snapshot on every write" to journal + snapshot. Every entity write used to end in a full-index msgpack encode (`saveIndex`) — O(entire index) blocking CPU per write, which at mailbox scale (~50k docs) made a single `update()` cost ~10 seconds inside the DO. Writes now append one per-doc row to a new `search_journal` table inside the same transaction as the entity row (last-write-wins per doc); cold starts replay the journal on top of the last snapshot; and the expensive full-index snapshot runs only as a scheduled compaction once a journal exceeds 500 rows, off the write path. Also fixes a latent rollback bug: a throw inside `transaction()`/`batch()` rolled back SQL but left the in-memory Orama index mutated — touched indexes are now invalidated on rollback so phantom docs can't be served or baked into the next snapshot.

## 1.0.4

### Patch Changes

- 2336fca: Fix updates/deletes throwing `Cannot read properties of null (reading 'length')` for docs restored from a persisted index. `toSparse()` materialized missing optional searchable fields as explicit `field: undefined` keys; the msgpack index save stores `undefined` as `null` (msgpack has no undefined), and after a DO cold start Orama's `remove()` crashes on a null array property — so an affected doc could never be updated or deleted again (every consumer write to it 500'd). `toSparse()` now omits null/undefined leaves entirely, and index load strips null values from restored docs so already-poisoned persisted indexes heal on their next cold start instead of needing a rebuild.

## 1.0.3

### Patch Changes

- ed3a41e: Fix the client worker losing every synced document past the first 1000 of a sync page. Orama's `removeMultiple` only processes its first batch (default 1000 ids) synchronously and runs the rest on fire-and-forget `setTimeout` chains — so the worker's remove-before-insert had those deferred batches fire AFTER `insertMultiple` and delete every just-inserted doc past #1000, while the synced window still advanced (a 2500-thread mailbox stabilized at exactly its newest 1000 threads and never refetched the rest). All `removeMultiple` calls now pass an explicit `batchSize` covering every id.

## 1.0.2

### Patch Changes

- 3450337: Fix DO cold starts rebuilding every search index and bumping its config_version, which forced every client into a permanent wipe-and-full-resync loop. The persisted orama config (JSON, function members dropped) was deep-compared against the live config (which always carries `components.getDocumentIndexId`), so the check failed on every wake. Both the index-config check and the sql_indexes definition check now compare against the serializable projection.

  Also normalize where-clause shorthands in both search paths: plain values and arrays on enum properties become `{eq}`/`{in}`, plain numbers become `{eq}` (Orama requires operation objects there and its throw surfaced as a 500), and Orama's filter-validation errors now return 400 instead of 500.

## 1.0.1

### Patch Changes

- 4652846: Raise the msgpack `maxDepth` to 4096 when persisting the saved Orama index. Large or deeply-nested indexes could exceed the default depth limit and fail to encode; the higher ceiling lets consumers with bigger indexes persist them without hitting the depth cap.
- 16f9b7f: Fix silent client-index document loss during large/live syncs (the "empty inbox" incident):

  - **Sync pages apply resiliently.** `insertMultiple` throws at the first invalid document, which silently dropped the rest of the page while the synced window still advanced — those documents were never refetched. Pages now fall back to per-document application, so one bad document costs only itself (loudly logged), never the page tail.
  - **Websocket entity events now carry the server's sparse (search-index) projection.** Clients previously inserted the FULL entity into an index built for the sparse schema; validation failures (arrays/objects/nulls) after the remove-before-insert silently evicted the document from the local index. The client indexes the `sparse` payload when present, projects full entities to the index schema otherwise, and rolls the synced window back + resyncs if an insert still fails.
  - **The client→server search-mode switch now measures the actual index size** (`count()`), not cumulative inserts — a live backfill re-syncs the same documents repeatedly and inflated the old counter past the threshold, abandoning the client index mid-sync.
  - **Equal-timestamp runs are never split across sync pages.** The server fetched exactly `limit` docs from Orama, so the "never split equal timestamps" trim could not see past the cut; the next page's exclusive boundary then skipped the rest of the run permanently. The fetch now grows until the boundary run is fully covered (legacy data only — writes get strictly monotonic timestamps).

- 0c92f48: Type-level fixes so consumer apps typecheck cleanly: the database schema's `Table` constraint no longer degenerates into an impossible `table_definition` union when a field generator's shape is `any`, and `StringFieldInputType` now matches the runtime (`tel` / `datetime-local` instead of `phone` / `datetime`); stripe's `PlanDefinition.entitlements` accepts `readonly string[]`; the images and ai request handles and utilities' `createDevHandle` are now generic over the event so they compose with SvelteKit's `Handle` without casts; the editor package no longer emits an `Editor` component export shadowed by the `Editor` class type (which made the component import type-only for consumers).
- Updated dependencies [0c92f48]
  - @delightstack/utilities@1.0.1

## 1.0.0

### Major Changes

- 8420739: First stable release (1.0.0). The DelightStack packages now version together at a coordinated, stable 1.0. This bump declares the public API of each package stable; individual packages may not have changed since their previous release.

### Patch Changes

- Updated dependencies [8420739]
  - @delightstack/utilities@1.0.0
