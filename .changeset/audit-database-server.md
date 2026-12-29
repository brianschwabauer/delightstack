---
'@delightstack/database': major
---

`createDatabaseHandle`'s `requireAuth` (on by default) now covers reads too: `GET /api/<entity>` and `GET /api/<entity>/<id>` answer a 401 without `event.locals.session`, before any hook runs, the same as writes and the sync endpoint already did. Before, anyone could page through a table with `?sparse=false` and get whole rows. An app that serves reads to signed-out visitors must pass `requireAuth: false` and check its writes in `beforeCreate`, `beforeUpdate` and `beforeDelete`.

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
