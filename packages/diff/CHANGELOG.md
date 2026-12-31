# @delightstack/diff

## 1.1.4

### Patch Changes

- 9e06ebd: Published straight from the repository's release workflow with npm trusted publishing, without a stored token.

## 1.1.3

### Patch Changes

- cadbfa3: A heavily edited large document no longer collapses into one delete and one insert as soon as a search passes `max_edit_distance`. The region is now cut at the furthest points the search reached and each part is diffed on its own, so unchanged text is still reported as equal; only the guarantee of a minimal edit script is given up near the cuts. The cap applies to each search direction, so a search gives up at an edit distance of about twice `max_edit_distance`; the README now says so.

  `diffWords` now reports a rewritten sentence as phrases instead of one-word changes alternating with the spaces between them: an equal span between two changes is folded into them when it is whitespace only or no longer than the change on each side of it. Exact `diffWords` output changes for such edits. `diffLines` and `diffTokens` are unchanged; use `diffTokens(tokenizeWords(a), tokenizeWords(b))` if you need the raw, minimal word diff.

  `tokenizeWords` keeps grapheme clusters whole: tag-sequence flags (England, Scotland, Wales), variation selectors after Han characters, combining marks after CJK characters, and keycaps such as `#️⃣` are single tokens, so a change never shows a lone selector or tag character.

  The whole diff now has a search budget of three times what one search that hits `max_edit_distance` spends, shared by every search. That keeps a diff fine-grained up to an edit distance of about three times the cap. Past that the budget runs out, and the region being searched and every region not yet diffed each become one delete plus one insert, after their common start and end are reported as equal. Two large unrelated texts therefore still end as a replace-everything diff, after a few capped searches' worth of work instead of one. The result always round-trips; lower `max_edit_distance` if you need a tighter worst case.

## 1.1.2

### Patch Changes

- c169672: crdt: the ProseMirror undo plugin no longer frees its `UndoManager` when the editor reconfigures its plugins; it frees it when the view is destroyed or the state stops holding it. `applyUpdate()` refuses an update over `MAX_INLINE_BLOB_BYTES` with `update_too_large` (413) before importing it, and rebuilds the live document from storage if the log write fails (`update_not_persisted`). The `error` message gains an optional `op_id`: the client drops that update from its outbox instead of resending it forever. `CrdtClient.last_error` says why `sync_state` is `error`, and the error now clears once a document is synced again (a reset or a local storage failure stays until the document is purged or reopened). OPFS write failures are recorded as `write_error` and reported as `storage_write_failed` instead of being swallowed. `compact()` skips with `snapshot_too_large` when a snapshot it needs cannot fit in a SQLite row, instead of throwing on every run.

  presence: the server pins each update's and reaction's `user.id` (and `name` / `image` when the session has `user_name` / `user_image`) to the websocket session, and scopes every presence id to its connection as `${ws_session_id}:${presence_id}`, so a client can only update or remove its own presence. A closing connection's presences are removed with one `presence:remove` carrying `ws_session_id`, which also works after the Durable Object hibernated. Deploy the server and client together: an older client shows its own scoped echo as a peer. Peers are pruned by when they were last heard from on the local clock, not by the sender's clock. Components use `@delightstack/styles` tokens instead of colour literals, pick black or white text for each user's colour, and show shadows in light mode only.

  diff: `tokenizeWords` splits Thai, Lao, Khmer and Myanmar at word boundaries and keeps Korean words whole, using `Intl.Segmenter` when the runtime has it. Other scripts tokenize exactly as before. The performance test budgets now use the fastest of five runs against a 300 ms ceiling, and `diffLines` gained a scaling test.

## 1.1.1

### Patch Changes

- 8d69525: The package's internal imports carry their `.js` extension.

  `dist/index.js` imported `'./diff.error'` and `'./diff.text'`, which are incomplete ESM
  specifiers. A bundler resolves them, so the browser and a Worker build were fine and the defect
  went unseen — but Node's ESM loader does not, so importing the package from a plain Node process
  (a script, or a Vitest file that had not inlined it) threw `Cannot find module`. Nothing about
  the API changed.

## 1.1.0

### Minor Changes

- 504543b: New package: `@delightstack/diff` — zero-dependency diffing.

  `diffWords(a, b)` and `diffLines(a, b)` return a flat list of `{ type: 'equal' | 'insert' | 'delete', text }` ops covering both texts. The core is the greedy O(ND) Myers algorithm in its linear-space (divide-and-conquer middle-snake) refinement, so memory is O(n + m) rather than O(n·m), and tokens are interned to integers so the inner loops compare numbers. Tokenization is lossless in both directions — the ops reassemble both original texts byte for byte, which is a property-tested invariant — and `tokenizeWords` / `tokenizeLines` / `diffTokens` are exported for callers who want to bring their own. Word tokenization is Unicode-aware: CJK, Kana and Hangul split per character, emoji stay whole as grapheme clusters (ZWJ sequences, skin tones, flags), and whitespace is its own token so paragraph reflow does not register as a change. A `max_edit_distance` guard (default 8192) bounds pathological inputs by degrading a region to a coarse replace rather than by timing out, so the output stays deterministic.

  `diffStructured(a, b, key)` diffs two sequences by stable identity and detects **moves**, which a text diff fundamentally cannot: it intersects the key sequences and takes the longest increasing subsequence of the survivors' old positions as the stable spine, in O(n log n). Every item from both sequences comes back exactly once in render order, with per-type counts. Duplicate keys throw a `DiffError` by default, or can be paired by occurrence with `{ duplicate_keys: 'index' }`.

  `renderDiffHTML(ops, options)` renders a diff as HTML with configurable tags and classes; every op's text is escaped, tag names are validated, and class names are escaped, so no input or option can inject markup. `escapeHTML` is exported alongside it.

  Errors are `DiffError` (`message`, `status`, `code`) — deliberately the same shape as `DelightError`, because the package depends on nothing at all, not even `@delightstack/utilities`.

  Measured on a development machine: `diffWords` over two 50,000-word documents ~58ms median, `diffLines` ~9ms, `diffStructured` over 20,000 blocks ~26ms. The suite asserts those budgets off CI, and asserts sub-quadratic scaling everywhere.
