---
'@delightstack/utilities': minor
---

New: `formatDate`, `relativeTime`, `formatDuration`, `formatBytes`, `formatMoney`, `plural`, `slugify`, `clamp` and `escapeHtml`.

`sortable` is rewritten without a dependency: other items make room as you drag, uneven rows and grids work, it scrolls near an edge, and Escape cancels. Its options are now `{ items, handle, enabled, onsort }`, and `onsort({ from, to, element })` is where you move the item in your data.

Removed:

- `selectable` (and the `selecto` and `dequal` dependencies)
- `formatToString` and `nowString`: use the new formatters
- `now`, which never updated: use `nowDate`
- Unused helpers: `calculateHash`, `retryFetch`, `seededRandom`, `randomNumberGenerator`, `encodeWebsafeBase64`, `decodeWebsafeBase64`, `parseUrl`, `isQueryTruthy`, `isQueryFalsey`, `encodeContentDisposition`, `getOSFriendlyPath`, and the color conversions other than `colorHash`
