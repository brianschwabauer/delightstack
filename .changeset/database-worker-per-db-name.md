---
'@delightstack/database': minor
---

- Each `db_name` gets its own worker. Tabs on the same `db_name` still share one SharedWorker, and a tab on another org no longer takes over the other tabs' worker, so two tabs on two orgs both stay live.
- `setScope()` to another `db_name` unhooks the client from the old worker and releases it, then connects to the new one. It no longer switches other tabs.
- Two `DatabaseClient`s with different `db_name`s in one tab now work independently.
- A write still in flight when the client leaves a worker gets up to 2 seconds to finish, then rejects with `scope_changed` (409) instead of never settling.
- New `headers` option: sent on every request the client and its worker make (reads, writes, sync, the offline queue, background refreshes, `fetch`, `uploadImage`). Use `headers: { 'Org-ID': org_id }` to name the org. `setScope()` accepts `{ headers }` too.
- `signOut({ databases })` now tells a tab that has one of those databases open to drop it, instead of that tab reopening it empty and showing empty lists.
