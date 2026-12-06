---
'@delightstack/crdt': minor
---

`IdbCrdtStorage` is implemented, and `storage: 'idb'` works instead of throwing. A `SharedWorker` cannot get OPFS's sync access handle (browsers give it to dedicated workers only), so `OpfsCrdtStorage` was never durable there; IndexedDB is. Each append is its own transaction, issued before `transact()` returns and committed in order; a snapshot fold is one transaction. The default backend is unchanged.
