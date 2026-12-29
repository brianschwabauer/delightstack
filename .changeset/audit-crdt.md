---
'@delightstack/crdt': patch
---

Typing an emoji directly before, after or in place of another emoji no longer throws "Cannot insert or delete utf-16 in the middle of the codepoint" in the ProseMirror binding. The text diff now never splits a surrogate pair, and still writes only what changed: typing an emoji between two others inserts just that emoji instead of deleting and re-creating its neighbor, which would have dropped a collaborator's mark or cursor on it.

A `snapshot('shallow')` no longer makes the document shallow after the Durable Object restarts. Hydration skips a shallow snapshot while the log rows it covers are still stored, so a restarted document serves incrementally every peer it could serve before, instead of answering `reset`.

`syncFor()` now records a peer at the `seq` its presented version proves it holds, not at the head it is sent. A reply lost with the socket, or a device that crashed before importing it, can no longer let compaction trim history that device still needs. The head counts once the peer's next request presents a version that covers it. `CrdtSyncResult.acked_seq` reports that proven `seq`. A cold peer, one presenting no version, is recorded at the head its bootstrap carries: it has no unsent work to protect, and a lost bootstrap just means it bootstraps again. A visitor that opens a document once no longer holds the whole log for `peer_floor_ttl_ms`.

`head_seq` no longer reads 0 after a compaction that trims the whole log. It is now the larger of the log's highest `seq` and the newest snapshot's `covers_seq`, so a `checkpoint()` or `snapshot()` taken before the next update records the real head instead of 0, and `listCheckpoints()` keeps such a checkpoint after the older ones instead of listing it first. `compact()` on an empty log still reports `nothing_to_do` rather than `peer_floor`.

A checkpoint taken where a snapshot already existed stays checkoutable after compaction. Before, a `checkpoint()` right after `snapshot()`, or right after a compaction that trimmed the whole log, relied on that snapshot, which compaction then deleted because it was unpinned, so `getVersion()` on the checkpoint answered 410 `frontier_unreachable`. `checkpoint()` now pins a snapshot already at its frontier, and `compact()` pins the snapshot of every checkpoint it covers before deleting anything, which also repairs documents already in that state on their next compaction. A checkpoint whose snapshot was already deleted cannot be recovered.

A compaction no longer loses the document when R2 is configured and the head already had a snapshot in R2, as after a `restore()` or a large `snapshot()`. The boundary snapshot at that frontier used to be dropped in favor of the R2 row, so after a restart hydration found nothing inline, the log was gone and the document came back empty or stale. The row now keeps the boundary's bytes inline as well.

A device that reconnects with unsent work now keeps the compaction floor it already had. Before, a device brought to the head that lost its socket before resending its offline edits was recorded at the head on reconnect, compaction could trim the history those edits depend on, and the server then refused them with 400 `invalid_update`, along with everything the device wrote after. A device seen for the first time is still recorded at what its version proves.

A peer answered with `reset` is now recorded at the head. It used to be recorded at the start of history, so every later `compact()` skipped with `peer_floor` until the user accepted the reset or `peer_floor_ttl_ms` passed.

An update that arrives before an update it depends on is no longer lost to compaction or a snapshot. While the document holds such an update, `compact()` skips with the new reason `pending_updates` (even with `force`), and `snapshot()` throws a 409 `DelightError` with code `pending_updates`. Both run normally once the missing update arrives. Code that switches over `CompactionSkipReason` should handle the new value.

Compaction and `snapshot()` no longer store a snapshot that does not rebuild the document. Loro's shallow export of a frontier with several heads, which three people typing at once is enough to produce, often throws on import or imports with the text in a different order; compaction used to store such a blob, delete the log, and come back empty after a restart, and a checkpoint taken there could not be read. Every snapshot blob is now imported into a fresh document and compared with what it stands for before anything is deleted, and a shallow blob that fails is stored as a full snapshot instead (`snapshot('shallow')` then returns `kind: 'full'`). The boundary snapshot must also take every update the compaction keeps and come out as the live document, which also covers an offline device's update that depends on history older than the boundary. When no snapshot can be proven, `compact()` skips with the new reason `snapshot_unverified` and writes nothing, and `snapshot()` throws a 500 `DelightError` with code `snapshot_unverified`. Code that switches over `CompactionSkipReason` should handle the new value.

A document whose stored state fails to load is no longer served. Before, a hydration that threw left a partial document that every later call treated as the real one, and a later compaction could snapshot it and delete the rest. Now every call throws until the stored state can be loaded.

Only one compaction runs at a time: a `compact()` call made while one is running returns the running one's promise. Before, a compaction waiting on an R2 upload could finish after a second one and drop an update that arrived in between. A run whose log or snapshots changed under it also skips with `snapshot_unverified`.

A snapshot at a frontier two log rows share (an update resent under a new `op_id`) no longer makes a restarted document come back empty after compaction. The snapshot row now never claims to cover more rows than the compaction replaced.

A device that edits offline between every connection no longer blocks compaction for good. While a device has unsent work its floor stays put, as before, but the version it presented is now stored, and the floor moves to what that version proves as soon as the server holds every op in it, even if the device has written more since. This adds a nullable `presented_version` column to `crdt_peer`, which existing documents get automatically.

`applyUpdate()` now says when an update could not be applied yet. `ApplyResult.left_pending` is true when the update was stored but is held back because an update it depends on never arrived (one refused for size, or lost); the caller should have the device send everything from the server's version again. `CrdtDocumentServer.has_pending_updates` says whether the document holds any such update.

`restore()` can no longer leave the live document ahead of its log. When the restore's row cannot be stored (too large, or the write fails), the document goes back to what the log holds and the call throws `update_too_large` (413) or `update_not_persisted` (500), the same as `applyUpdate()`.

An update from a device whose history was trimmed by compaction is now refused with 410 `reset_required` instead of 400 `invalid_update`: the device must discard its local copy and bootstrap again. A blob that is not a valid update still gets `invalid_update`. Clients that map `applyUpdate()` errors should treat `reset_required` like a `reset` sync.

Loro 1.14.1 panics instead of throwing for some updates whose dependencies were trimmed. `applyUpdate()` now rebuilds the live document from the log after such a panic, so a half-applied import can't stay in memory, and answers `reset_required` when the document has trimmed history.
