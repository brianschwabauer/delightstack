---
'@delightstack/crdt': minor
'@delightstack/presence': minor
'@delightstack/diff': patch
---

crdt: the ProseMirror undo plugin no longer frees its `UndoManager` when the editor reconfigures its plugins; it frees it when the view is destroyed or the state stops holding it. `applyUpdate()` refuses an update over `MAX_INLINE_BLOB_BYTES` with `update_too_large` (413) before importing it, and rebuilds the live document from storage if the log write fails (`update_not_persisted`). The `error` message gains an optional `op_id`: the client drops that update from its outbox instead of resending it forever. `CrdtClient.last_error` says why `sync_state` is `error`, and the error now clears once a document is synced again (a reset or a local storage failure stays until the document is purged or reopened). OPFS write failures are recorded as `write_error` and reported as `storage_write_failed` instead of being swallowed. `compact()` skips with `snapshot_too_large` when a snapshot it needs cannot fit in a SQLite row, instead of throwing on every run.

presence: the server pins each update's and reaction's `user.id` (and `name` / `image` when the session has `user_name` / `user_image`) to the websocket session, and scopes every presence id to its connection as `${ws_session_id}:${presence_id}`, so a client can only update or remove its own presence. A closing connection's presences are removed with one `presence:remove` carrying `ws_session_id`, which also works after the Durable Object hibernated. Deploy the server and client together: an older client shows its own scoped echo as a peer. Peers are pruned by when they were last heard from on the local clock, not by the sender's clock. Components use `@delightstack/styles` tokens instead of colour literals, pick black or white text for each user's colour, and show shadows in light mode only.

diff: `tokenizeWords` splits Thai, Lao, Khmer and Myanmar at word boundaries and keeps Korean words whole, using `Intl.Segmenter` when the runtime has it. Other scripts tokenize exactly as before. The performance test budgets now use the fastest of five runs against a 300 ms ceiling, and `diffLines` gained a scaling test.
