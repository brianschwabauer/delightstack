---
'@delightstack/crdt': minor
---

- A refused update puts the document into the reset state instead of being dropped. Before, the client kept the refused operations in its document and went on sending later edits, which all depend on them in Loro, so the server could only park those edits while the device showed "synced". Now `on_reset` fires with `reason: 'refused'`, the refused commit and everything after it count as `unacked_ops` and stay readable in the handle, `transact()` throws `reset_required`, and nothing more is sent until the document is purged. `CrdtResetInfo` gains `reason: 'behind' | 'refused'`.
