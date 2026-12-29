---
'@delightstack/database': patch
---

A write to one row now refetches only the `db.get` handles reading that row. Before, every create, update or delete in the tab refetched every live `db.get` handle from the worker.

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
