---
'@delightstack/diff': patch
---

A heavily edited large document no longer collapses into one delete and one insert as soon as a search passes `max_edit_distance`. The region is now cut at the furthest points the search reached and each part is diffed on its own, so unchanged text is still reported as equal; only the guarantee of a minimal edit script is given up near the cuts. The cap applies to each search direction, so a search gives up at an edit distance of about twice `max_edit_distance`; the README now says so.

`diffWords` now reports a rewritten sentence as phrases instead of one-word changes alternating with the spaces between them: an equal span between two changes is folded into them when it is whitespace only or no longer than the change on each side of it. Exact `diffWords` output changes for such edits. `diffLines` and `diffTokens` are unchanged; use `diffTokens(tokenizeWords(a), tokenizeWords(b))` if you need the raw, minimal word diff.

`tokenizeWords` keeps grapheme clusters whole: tag-sequence flags (England, Scotland, Wales), variation selectors after Han characters, combining marks after CJK characters, and keycaps such as `#️⃣` are single tokens, so a change never shows a lone selector or tag character.

The whole diff now has a search budget of three times what one search that hits `max_edit_distance` spends, shared by every search. That keeps a diff fine-grained up to an edit distance of about three times the cap. Past that the budget runs out, and the region being searched and every region not yet diffed each become one delete plus one insert, after their common start and end are reported as equal. Two large unrelated texts therefore still end as a replace-everything diff, after a few capped searches' worth of work instead of one. The result always round-trips; lower `max_edit_distance` if you need a tighter worst case.
