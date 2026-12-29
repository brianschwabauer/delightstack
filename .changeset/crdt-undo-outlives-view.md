---
"@delightstack/crdt": patch
---

The ProseMirror undo plugin no longer frees its `UndoManager` while the editor state still holds it. It freed the manager whenever the view it was built with was destroyed, so an editor unmounted and mounted again over the same state (`@delightstack/editor`'s `unmount()` then `mount()`, which `<Editor>` does when its attachment re-runs), or one that ran a transaction or reconfigured while it had no view, threw `null pointer passed to rust` from `canUndo`. The plugin now counts the views over a state and frees the manager once none has held it for a microtask. With no view, `canUndo` and `canRedo` answer `false`; the next view starts a fresh stack. `LoroUndoState.manager` is now `UndoManager | null`.
