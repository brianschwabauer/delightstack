---
'@delightstack/database': patch
---

- An update or create body with a `__proto__`, `constructor` or `prototype` key no longer writes into `Object.prototype` on the server. Before, any user who could edit one row could make read-only fields writable for every request on that Durable Object.
- Adding a `.unique()` field or a required foreign key to a table that already has rows no longer stops the database from starting. SQLite can't `ADD COLUMN` either one: the unique field is added with a unique index in its place, and the required foreign key is added nullable (the existing rows have nothing valid to reference), which `schemaReport()` shows as drift until a migration backfills it. Any other column SQLite refuses is logged, listed as missing in `schemaReport()` and retried on the next wake.
- `list()` cursors return every row exactly once when the sort field has repeated or empty values. A cursor now continues after the last row's position in the full ordering (the sort fields, empty values last, then the primary key) instead of after its sort value alone. Cursors from earlier versions are refused with `invalid_cursor`.
- A non-integer `limit` on `list()` or `sync()` is truncated instead of reaching SQL.
