---
"@delightstack/crdt": patch
---

Replacing or converting several blocks at once is stored correctly. A new block could be deleted again by the next one, so the edit threw, the screen stayed as it was, and the stored document lost blocks. Such an edit is also one undo step now, and redoing it brings the blocks back with their text.
