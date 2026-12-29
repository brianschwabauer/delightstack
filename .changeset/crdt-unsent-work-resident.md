---
"@delightstack/crdt": patch
---

A document with unsent commits now stays in memory until the server acks them, offline too, and a new `CrdtClient` loads every stored document with unsent commits at startup. Before, a document closed offline was dropped after the idle window, and one left on disk when the app closed was only sent once something opened it again, while `pending_count` read 0. `open()` on a destroyed client now rejects with `client_destroyed` instead of loading a document into it.
