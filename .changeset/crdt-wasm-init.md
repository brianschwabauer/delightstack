---
'@delightstack/crdt': patch
---

`/client` now instantiates the `loro-crdt/web` wasm before it creates any `LoroDoc` (`CrdtClient.open()` awaits the new `loroReady()`), and `EMPTY_FRONTIER` is a literal instead of being computed at import. Before this, importing `/client` threw in every browser.
