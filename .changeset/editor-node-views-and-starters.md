---
'@delightstack/editor': minor
---

Svelte node views no longer `flushSync` from their constructor, so building one inside an effect (mount, a `suggest()` menu) cannot rewind the host's pending state. `mount()` shows transactions a plugin view dispatches while the view is being built, `<Editor>` unmounts the instance it mounted even if its `editor` prop has changed, and the new `quick_starters` prop sets or turns off the empty-document chips. Callout bodies keep their block spacing.
