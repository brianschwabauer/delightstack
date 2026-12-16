---
"@delightstack/database": patch
---

A transaction sent with an `op_id` no longer fails with `SQLITE_TOOBIG` when its results are large. The op log used to store the whole result array as one JSON value, so a big cascade (for example trashing a folder of ninety documents) passed SQLite's per-value limit and rolled back the write itself. Each operation's result is now its own op-log row, so the size is bounded by the row it describes; a replay and `appliedOperation()` still return the original array. Transaction results also get the same rule creates and updates already had: blob columns are recorded as omitted and vectors are dropped.
