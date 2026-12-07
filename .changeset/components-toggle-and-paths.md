---
'@delightstack/components': minor
---

`Button` keeps a caller's `aria-pressed` outside a selectable `ButtonGroup`, so a toggle button is announced as one. New per-component export paths `./actions/Button.svelte`, `./display/Tree.svelte`, `./display/SplitPane.svelte` and `./feedback/Toast.svelte`, so an app can import one component without pulling its whole barrel into the same chunk.
