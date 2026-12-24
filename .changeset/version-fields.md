---
'@delightstack/database': minor
---

`createDatabaseHandle` can refuse an update made from a stale row. Name the field that changes with every version, `version_fields: { document: 'rev' }`, and the write only goes through while the row still has the value `beforeUpdate` saw. Of two updates sent from the same version, the second gets a 409 (`entity_changed`) and nothing of it is written. Before, both could pass the hook's own check and the second silently overwrote the first.

`update()` takes the same check directly: `db.update(type, id, data, { expected: { rev: 3 } })` compares inside the transaction that writes. The options type is exported as `UpdateOptions`.
