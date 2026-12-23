---
'@delightstack/database': patch
---

`destroy()` works on a database that has set an alarm (it failed with `SQLITE_AUTH`, which was every database after its first day's housekeeping), and it resolves for the caller instead of always rejecting with "Destroyed database"
