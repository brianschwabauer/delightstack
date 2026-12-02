---
'@delightstack/database': patch
---

ListHandle: live pushes keep landing after `refresh()`, or after a query change that was answered once while the subscription was still connecting. The one-shot claimed a newer sequence token than the worker's subscription knew, so every later push was dropped as stale and the list froze until a reload.

`db.update()` accepts patches again for a table typed only as `Database.Table` (such as the one `defineImageTable()` returns). 3.1.0's readonly-field check read every key of an erased table as readonly, so each field of the patch was typed `never`.
