---
'@delightstack/database': patch
---

String keys and other `enum`-indexed strings now type as `string` (not `string | number`), and a bare value is accepted in `where` for them. The change-capture trigger splits a wide table's before-image across `json_object` and `json_set` calls of at most 101 arguments, so a history table with more than 63 columns no longer fails `CREATE TRIGGER` under workerd's 127-argument cap. The flaky worker-search equivalence test now uses the table's own index schema.
