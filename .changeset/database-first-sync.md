---
'@delightstack/database': patch
---

Reads, searches and queued writes no longer fail with "The database connection is closing" while the browser's database is being upgraded, which happened on the first sync in a new browser and after a schema change.
