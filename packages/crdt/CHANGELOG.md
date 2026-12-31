# @delightstack/crdt

## 0.7.3

### Patch Changes

- 9e06ebd: Published straight from the repository's release workflow with npm trusted publishing, without a stored token.
- Updated dependencies [9e06ebd]
  - @delightstack/utilities@2.0.1

## 0.7.2

### Patch Changes

- aa5ace8: Typing an emoji directly before, after or in place of another emoji no longer throws "Cannot insert or delete utf-16 in the middle of the codepoint" in the ProseMirror binding. The text diff now never splits a surrogate pair, and still writes only what changed: typing an emoji between two others inserts just that emoji instead of deleting and re-creating its neighbor, which would have dropped a collaborator's mark or cursor on it.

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

- 90f4b5c: The ProseMirror binding now seeds an empty document with the same operations on every device. Before, each device seeded the root with its own write, so two devices that seeded one document before either had seen the other (one wrote a new note offline, the other opened it before that body reached the server) created two `children` lists at one map key, and the merge kept one: about half the time, everything the first device wrote was gone on every device. The seed is built from the schema's empty document under a peer id hashed from its own encoded operations (so two builds that write different operations can never put them under one id) and imported, and the editor's own document is reconciled on top as before. The seed's peer id is kept below 2^32, so a bare seed loses the tie to a whole-document write made without an editor (`commitPmDoc` onto an empty root): a capture survives the other device having opened the note.
- 90f4b5c: The ProseMirror undo plugin no longer frees its `UndoManager` while the editor state still holds it. It freed the manager whenever the view it was built with was destroyed, so an editor unmounted and mounted again over the same state (`@delightstack/editor`'s `unmount()` then `mount()`, which `<Editor>` does when its attachment re-runs), or one that ran a transaction or reconfigured while it had no view, threw `null pointer passed to rust` from `canUndo`. The plugin now counts the views over a state and frees the manager once none has held it for a microtask. With no view, `canUndo` and `canRedo` answer `false`; the next view starts a fresh stack. `LoroUndoState.manager` is now `UndoManager | null`.
- 689aec9: A document with unsent commits now stays in memory until the server acks them, offline too, and a new `CrdtClient` loads every stored document with unsent commits at startup. Before, a document closed offline was dropped after the idle window, and one left on disk when the app closed was only sent once something opened it again, while `pending_count` read 0. `open()` on a destroyed client now rejects with `client_destroyed` instead of loading a document into it.
- Updated dependencies [e1c7472]
  - @delightstack/utilities@2.0.0

## 0.7.1

### Patch Changes

- 77118a1: Replacing or converting several blocks at once is stored correctly. A new block could be deleted again by the next one, so the edit threw, the screen stayed as it was, and the stored document lost blocks. Such an edit is also one undo step now, and redoing it brings the blocks back with their text.

## 0.7.0

### Minor Changes

- 0f2e40a: - A refused update puts the document into the reset state instead of being dropped. Before, the client kept the refused operations in its document and went on sending later edits, which all depend on them in Loro, so the server could only park those edits while the device showed "synced". Now `on_reset` fires with `reason: 'refused'`, the refused commit and everything after it count as `unacked_ops` and stay readable in the handle, `transact()` throws `reset_required`, and nothing more is sent until the document is purged. `CrdtResetInfo` gains `reason: 'behind' | 'refused'`.

### Patch Changes

- 2d3fc7d: Depend on other delightstack packages by caret range instead of an exact version, so an app gets one copy of each (one `DelightError` class, so `instanceof` checks work across packages).
- Updated dependencies [a3b6364]
- Updated dependencies [22e5232]
  - @delightstack/utilities@1.5.0

## 0.6.1

### Patch Changes

- b1133ae: `/client` now instantiates the `loro-crdt/web` wasm before it creates any `LoroDoc` (`CrdtClient.open()` awaits the new `loroReady()`), and `EMPTY_FRONTIER` is a literal instead of being computed at import. Before this, importing `/client` threw in every browser.

## 0.6.0

### Minor Changes

- 716d3bf: `IdbCrdtStorage` is implemented, and `storage: 'idb'` works instead of throwing. A `SharedWorker` cannot get OPFS's sync access handle (browsers give it to dedicated workers only), so `OpfsCrdtStorage` was never durable there; IndexedDB is. Each append is its own transaction, issued before `transact()` returns and committed in order; a snapshot fold is one transaction. The default backend is unchanged.

## 0.5.1

### Patch Changes

- Updated dependencies [6bfd061]
  - @delightstack/utilities@1.4.1

## 0.5.0

### Minor Changes

- c169672: crdt: the ProseMirror undo plugin no longer frees its `UndoManager` when the editor reconfigures its plugins; it frees it when the view is destroyed or the state stops holding it. `applyUpdate()` refuses an update over `MAX_INLINE_BLOB_BYTES` with `update_too_large` (413) before importing it, and rebuilds the live document from storage if the log write fails (`update_not_persisted`). The `error` message gains an optional `op_id`: the client drops that update from its outbox instead of resending it forever. `CrdtClient.last_error` says why `sync_state` is `error`, and the error now clears once a document is synced again (a reset or a local storage failure stays until the document is purged or reopened). OPFS write failures are recorded as `write_error` and reported as `storage_write_failed` instead of being swallowed. `compact()` skips with `snapshot_too_large` when a snapshot it needs cannot fit in a SQLite row, instead of throwing on every run.

  presence: the server pins each update's and reaction's `user.id` (and `name` / `image` when the session has `user_name` / `user_image`) to the websocket session, and scopes every presence id to its connection as `${ws_session_id}:${presence_id}`, so a client can only update or remove its own presence. A closing connection's presences are removed with one `presence:remove` carrying `ws_session_id`, which also works after the Durable Object hibernated. Deploy the server and client together: an older client shows its own scoped echo as a peer. Peers are pruned by when they were last heard from on the local clock, not by the sender's clock. Components use `@delightstack/styles` tokens instead of colour literals, pick black or white text for each user's colour, and show shadows in light mode only.

  diff: `tokenizeWords` splits Thai, Lao, Khmer and Myanmar at word boundaries and keeps Korean words whole, using `Intl.Segmenter` when the runtime has it. Other scripts tokenize exactly as before. The performance test budgets now use the fastest of five runs against a 300 ms ceiling, and `diffLines` gained a scaling test.

### Patch Changes

- Updated dependencies [6e97deb]
  - @delightstack/utilities@1.4.0

## 0.4.6

### Patch Changes

- Updated dependencies [9c89d53]
  - @delightstack/utilities@1.3.3

## 0.4.5

### Patch Changes

- Updated dependencies [0964acc]
  - @delightstack/utilities@1.3.2

## 0.4.4

### Patch Changes

- Updated dependencies [8a84565]
  - @delightstack/utilities@1.3.1

## 0.4.3

### Patch Changes

- Updated dependencies [3112675]
  - @delightstack/utilities@1.3.0

## 0.4.2

### Patch Changes

- 1341342: Binding coverage for attribute-only edits

  Tests only — no behaviour changed. The ProseMirror binding was proved for text, marks, structure
  and undo, and never for an edit that changes **only a node's attributes**, which is what a node
  view editing an attr-backed field (a callout's title, an image's caption) produces on every
  keystroke.

  Six cases, and each one names a guarantee a consumer is entitled to rely on: an attr-only edit is
  **one Loro operation** and reaches the other peer as a **markup step rather than a replacement**
  (a replacement would throw away every cursor inside the block); two peers changing **different
  keys** of one node's attributes keep both, because the attributes are a `LoroMap` and merge per
  key; two peers changing the **same** key converge on one winner rather than diverging; and an
  attr change is its own undo step, which undoes without touching the key the other peer wrote.

  `TEST_SCHEMA` gains a `callout` node — a block with more than one attribute worth changing on its
  own — so the fixture has the shape the case actually arises in.

- Updated dependencies [8d69525]
  - @delightstack/utilities@1.2.2

## 0.4.1

### Patch Changes

- Updated dependencies [2721e99]
  - @delightstack/utilities@1.2.1

## 0.4.0

### Minor Changes

- aa84486: `@delightstack/crdt/prosemirror`: a hand-written Loro ⇄ ProseMirror binding

  A new entry point binding a `LoroDoc` to a ProseMirror `EditorState`. It lives in the CRDT
  package, not the editor, so `@delightstack/editor` never takes a wasm dependency;
  `prosemirror-model` and `prosemirror-state` are optional peers, so `/server` and `/client`
  bundles never see ProseMirror either.

  `loro-prosemirror` was the reference, not the implementation. Four things it does
  differently, each of which had to be a rewrite rather than a patch:

  - **Writes are reconciled, not rewritten.** Typing one character emits one Loro operation.
    Replacing a paragraph's text container because a character changed would destroy every
    concurrent edit inside it and mint a fresh container per keystroke.
  - **Remote changes arrive as minimal ProseMirror steps.** The projection reuses the same
    node objects for untouched subtrees, so the diff finds the changed range by reference
    comparison — not `tr.replace(0, doc.content.size, …)`, which throws away decorations and
    node views on every remote keystroke.
  - **The caret is anchored _before_ the import and restored in the same transaction.**
    Upstream builds its Loro `Cursor` from the absolute position after importing, so it
    anchors to whichever character slid into that offset, then restores a tick later in a
    `setTimeout`. Measured: caret at 11, a peer inserts five characters at 0, caret still
    reads 11 and the next keystroke lands mid-word. It now reads 16.
  - **Undo is Loro's `UndoManager`, scoped to the local peer.** `prosemirror-history`'s stack
    is a list of steps applied to _this editor_, including a collaborator's paragraph and an
    agent's rewrite, so `Cmd+Z` deletes someone else's work. Peer scoping alone is not enough:
    undoing an operation that _created a container_ deletes the container, and a deleted
    container takes every concurrent edit inside it. So containers are created in their own
    commit under an origin the undo manager excludes, and an undo step holds only the
    characters somebody typed. Undoing block creation still removes the block — that is a
    structural edit the user made.

  Also exported: `pmDocFromLoro` / `writePmDocToLoro` for a `pm_doc` projection with no editor
  attached, `pmDocAtFrontier` + `restorePmDoc` for restoring a version that survived
  compaction only as a snapshot (the server's `revertTo` cannot reach those), and
  `crdtBindingFromDoc` for driving a bare `LoroDoc`.

  **`@delightstack/editor`:** the `history` factory may now return a `HistoryImplementation`
  (`{ plugins, undo, redo, canUndo, canRedo }`) instead of a bare `Plugin[]`. It takes over
  `Mod-z`/`Mod-y`/`Mod-Shift-z`, `undo()`, `redo()`, `can_undo` and `can_redo` as a set —
  previously a factory replaced the plugin but left the commands and the reactive flags
  pointing at a `prosemirror-history` that was no longer installed, so the toolbar reported
  an undo depth of zero and `editor.undo()` silently did nothing. Existing `history` values
  (`false`, an options object, a `Plugin[]` factory) are unchanged.

## 0.3.0

### Minor Changes

- ae37430: The **client** half: `@delightstack/crdt/client` now exists alongside `/server`, and the `exports` map lists it. `CrdtClient` owns a set of open Loro documents, their local persistence and the conversation with the document servers; it owns neither the connection nor the schema.

  **The bootstrap gate, which is the reason most of this is shaped the way it is.** A Loro shallow snapshot imports only into a document whose version already covers the snapshot's shallow start — an _empty_ document being the special case that always works. A rich-text editor's very first transaction writes an empty document into the CRDT, and that single operation is enough: after it, a compacted server can never bootstrap the device. `import()` returns `{ success: {}, pending: {} }`, throws nothing, and leaves the document untouched, so both sides believe they are fine while the device stops syncing forever. `open()` therefore returns a handle that is `loading`, cleared on the first of the server's `sync`, local storage already holding operations, or `bootstrap_timeout_ms` (default 1.5s, so a genuinely offline first run still works) — and `transact()` **throws `bootstrap_pending`** until then. The rule was already written down and it was not enough; the gate has teeth. `await handle.ready()` before mounting an editor.

  **Transport is injected, mirroring how the server kept it out via `syncFor()`.** `CrdtTransport` is `connected` / `send` / `onMessage` / `onConnectionChange`, and messages are structured objects carrying `Uint8Array` payloads rather than frames, so framing stays a wire decision. The message set maps one-to-one onto the server: `subscribe` → `syncFor()`, `update` → `applyUpdate()`. In a real app one connection already carries metadata sync and presence, so a CRDT package that opened its own would be a second socket, a second reconnect policy and a second auth handshake — and an interface is a transport a test can partition mid-edit. Re-subscribing on reconnect _is_ the catch-up protocol (the server answers with a version-vector diff, which covers an offline session of any length), so a transport that reconnects without firing `onConnectionChange` leaves documents stuck.

  **Durability.** `transact()` is synchronous and appends the update blob to the local pending log before returning; persistence completing and the network send are fire-and-forget. That is only enforceable with `createSyncAccessHandle()`, which is worker-only — run this layer in a SharedWorker. `OpfsCrdtStorage` still works on the main thread through `createWritable()`, where the write is merely _queued_ synchronously, and reports which you got as `.durable`. On disk each document is a snapshot plus an append-only log of framed records (updates and ack tombstones), folded every `snapshot_every` records; a truncated tail from a crash mid-append is dropped rather than failing the open. Remote blobs are logged too, since the snapshot is only rewritten periodically. Unacked local blobs are re-appended _after_ a fold even though the snapshot already contains their operations — the snapshot preserves the content but only a log record preserves the `op_id`, and without it a reload loses the ability to resend.

  **Sending.** Debounced by `send_debounce_ms` (default 200ms), with a run of never-sent commits coalesced into one update by re-exporting from the first one's version vector; the spike measured ~90 bytes of CRDT inside a ~175 byte frame per keystroke, so roughly half the traffic was framing. Blobs already on the wire are never re-coalesced — that would re-mint their `op_id` and defeat the server's deduplication — so a reconnect resends them unchanged, in order. Nothing is sent before the connection's `subscribe` has been answered, because the answer is where `reset` lives.

  **Eviction and quota are two different things.** A document stays resident `idle_evict_ms` (default 5 minutes) after its last reader, then is snapshotted and dropped from memory; `open()` restores it. A document holding unacked commits is not evicted, since dropping it leaves nothing in memory to resend from. Separately, `quota_bytes` (default 2GB) is a soft cap on local body storage swept LRU by whole document — never a resident document, and **never one holding unacked local commits**, so quota pressure can never be a route to losing an edit the server has not seen.

  **`reset` is surfaced, never applied.** When the server says this device predates the retained history, the client marks the handle unusable (`transact()` throws `reset_required`), sets `sync_state` to `error`, and calls `on_reset({ node_id, unacked_ops })`. Discarding a user's offline work is a decision a UI makes; `purge(node_id)` then `open(node_id)` is the recovery path.

  `sync_state` (`synced` / `syncing` / `offline` / `error`) and `pending_count` are Svelte 5 runes, so `svelte` is now an **optional** peer dependency. `storage: 'idb'` throws `not_implemented` on purpose: IndexedDB cannot offer the synchronous append `transact()` promises, so an IndexedDB backend would quietly weaken the contract rather than widen support. `MemoryCrdtStorage` is exported for tests and for environments with no durable storage at all.

  **Tests.** The client suite drives `CrdtClient` against the real `CrdtDocumentServer` over real SQLite through a loopback transport, including a test that first _demonstrates_ the empty-doc-then-compacted-server trap against the real server and then shows the gate preventing it. OPFS does not exist in Node and no DOM shim implements it, so storage is exercised through `MemoryCrdtStorage` — the same interface storing the same framed bytes, which keeps framing, tombstones, reload replay, snapshot folding and the quota sweep real. Not covered, deliberately: that `createSyncAccessHandle().write()` really is synchronous in a browser, the main-thread positional-append path, two-worker handle contention, and browser-initiated eviction.

## 0.2.0

### Minor Changes

- 0256a8c: New package: collaborative document storage for Cloudflare Durable Objects, built on Loro. This changeset covers the **server** half; the client and ProseMirror entries are declared but not yet implemented.

  **`CrdtDocumentServer`.** One Durable Object per document, holding one Loro document plus the append-only log that produced it, and everything derived from that pair. `applyUpdate(op_id, actor, blob)` dedupes on a client-generated `op_id` — every mutation in a local-first system crosses at least one retry boundary, so a repeat is normal traffic: it returns `applied: false` with the current frontier and the original `seq`, and appends nothing, so the _log_ does not grow on retries even though Loro's `import` is idempotent anyway. `listUpdates()` and `listSessions()` are derived from stored metadata (`frontier` after applying, `byte_size`) and never decode an update blob, which is what makes opening the history rail on every document affordable; sessions — same actor, gap under `session_gap_ms`, no checkpoint between — are computed at read time and never stored, so the grouping gap stays a UI tuning knob rather than a migration. `checkpoint()`, `restore()`, `getVersion()`, `snapshot()`, `compact()` and `runProjection()` complete the surface.

  **Entry points are pinned per environment, deliberately.** Loro ships several wasm builds behind one specifier and export-condition resolution picks a broken one in two of the three environments that matter: in workerd the `browser` build throws at module scope (the Worker never boots), and under Vite the `bundler` build is refused outright. `@delightstack/crdt/server` names `loro-crdt/bundler` and `@delightstack/crdt/client` names `loro-crdt/web` (streaming compile — the `browser` build fetches 3.2MB with a **synchronous XHR** and decodes it byte by byte on the main thread), while the root entry is types only and pulls in no wasm at all. Server code imports Loro from `src/loro.server.ts` and never from the bare specifier, so there is exactly one place to get this wrong.

  **Three methods are async, against the original design sketch.** Snapshots above `inline_snapshot_max_bytes` (512KB default) are tiered to R2, and R2 is async, so `getVersion`, `snapshot` and `compact` return promises; a synchronous `getVersion` could only ever read inline snapshots and would silently cap the document size at which history works. Everything on the hot path stays synchronous, because DO SQLite and Loro both are.

  **Compaction, and the three Loro behaviours it is built around.** `export({ mode: 'shallow-snapshot', frontiers: F })` does **not** export the state at `F` — `F` is where retained history _starts_, and the exported state is always the document's current state, so a snapshot "at a checkpoint" has to come from a throwaway document replayed to that checkpoint first. `forkAt()` is not implemented on shallow documents, so time travel is replay-then-export rather than fork; and because exporting a `checkout()`-ed document exports its whole oplog state rather than the checked-out state, the throwaway document's log must _end_ at the target. A version whose blobs were discarded and which is not a checkpoint throws `frontier_unreachable` (410) rather than being approximated with the nearest snapshot. Every checkpoint at or before the boundary gets a pinned snapshot at its exact frontier before a single blob is deleted, and steps 2–4 run in one `transactionSync`.

  **Compaction can decline, and that is the invariant rather than a failure.** Checkpoint snapshots are mandatory and cost more than the op blobs they replace on small or checkpoint-dense documents — a 9-op document was measured growing 871B → 1188B, and the package's own 10,000-edit/50-checkpoint test is another case where the snapshots outweigh the whole log. So the transaction measures its own result and rolls itself back with `skipped_reason: 'would_not_shrink'` rather than letting "compaction never increases stored bytes" be false. `below_threshold`, `retention_forever`, `nothing_to_do` and `peer_floor` are the other reasons; `{ force: true }` overrides all of them for an explicit user action.

  **The peer floor.** Once history is trimmed to a shallow start, a peer whose version predates that start is unrecoverable in _both_ directions: it cannot be caught up (a shallow snapshot imported into a document behind its shallow start returns success and changes nothing) and its own operations can never be accepted, because their dependencies are gone on the server too. Nothing throws — the device just stops syncing forever while both sides believe they are fine. So `compact()` never trims past `min(acked_seq)` over peers seen within `peer_floor_ttl_ms` (30 days). Peers are registered by `syncFor()`, which also makes the incremental-vs-bootstrap decision that cannot be delegated (`shallowSinceVV().compare(peer_version)` — an `export({ mode: 'update', from })` on a shallow document returns a blob whose dependencies were trimmed and the receiver reports success anyway), or explicitly via `notePeer()`/`forgetPeer()`. A device that reappears past the TTL is told `kind: 'reset'`, which is data-losing and must be surfaced, not performed quietly. A document with no registered peers has no floor — correct for a server-authoritative deployment, wrong for one with real offline devices.

  **Tests.** A seeded convergence harness — 2–5 peers from a common base, randomized edit scripts (insert, delete, replace, split, join, move, format, image, same-offset typing), random partition and reconnect, delivery in random order with duplicates, then every peer asserted byte-identical on content, markdown projection, block ids and version vector. 50 scenarios in CI, `CRDT_SCENARIOS=500` for nightly; failing seeds are checked in as regression cases. Plus the known-hard cases and one test per history invariant, including the real version of "every checkpoint stays checkoutable forever": 10,000 edits, 50 checkpoints, compaction run to completion, all 50 checked out and compared byte for byte. The Durable Object harness runs the real class against real SQLite through `node:sqlite`, because a mock that records SQL strings can only prove the statements were issued, not that they were right.

### Patch Changes

- Updated dependencies [a3e0a38]
  - @delightstack/utilities@1.2.0
