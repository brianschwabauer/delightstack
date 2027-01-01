# @delightstack/utilities

## 2.3.0

### Minor Changes

- b29b404: `focusTrap`: focusing the container itself, or giving focus back when the trap ends, no longer scrolls the page. An element inside that takes focus is still scrolled into view. `preventScroll: false` scrolls in every case, as before, and `true` never does.

## 2.2.0

### Minor Changes

- a71516c: `focusTrap` takes `allowOutsideFocus`, and Modal `allow_outside_focus`: which elements outside may hold focus while the trap stays up. A payment script's bank confirmation, drawn over the page in its own iframe, can now be typed into while a Modal is open

## 2.1.0

### Minor Changes

- de77ce5: Works with SvelteKit 3 as well as SvelteKit 2.

  - The peer range is `^2.0.0 || ^3.0.0`, and the types resolve in both.
  - `createDevHandle` takes `env`: pass `env` from `cloudflare:workers`, where SvelteKit 3's Cloudflare adapter keeps the bindings. Without it, it patches `event.platform.env` as before.
  - Auth reads a visitor's place from the request when there is no `event.platform`, so sessions keep their city and country.
  - The auth and billing guards can send people to a sign-in or pricing page on another domain, which SvelteKit 3 otherwise refuses.

## 2.0.1

### Patch Changes

- 9e06ebd: Published straight from the repository's release workflow with npm trusted publishing, without a stored token.

## 2.0.0

### Major Changes

- e1c7472: New `thumbHashToDataURL(hash)` decodes a ThumbHash to a PNG data URL, byte-for-byte the same as the `thumbhash` package's function of that name, so a package that only shows placeholders no longer needs that dependency.

  `ripple()` now removes its ripple element once the fade has had time to finish, even when no `transitionend` arrives. Before, under `prefers-reduced-motion` (where the global stylesheet makes every transition 0s), each press left an empty `div` behind in the element.

  `DelightError.from` accepts a status only when it is an integer from 400 to 599 (a numeric string such as `"404"` is converted); anything else becomes 500. Before, `from({ status: 0 })` or `from({ status: 1000 })` made `toResponse()` throw a `RangeError`, and a success status could be copied onto an error.

  `DelightError.from(new Error(message))` reads JSON out of the message only when it holds a `DelightError.transferable()` envelope (text a runtime puts in front of it, such as an error name, is still skipped). Before, everything up to the first `{` was dropped and whatever followed was parsed, so `new Error('Upstream said {"status":200}')` turned into "Unknown error" with status 200. `DelightError.from('some string')` reads the string as a serialized error only when the whole string is one JSON object; any other string is the message as written. `DelightError.from(DelightError.transferable(...))` now returns the unwrapped error, with the original message, instead of the instance whose message is the JSON envelope.

  The `detail` field's doc comment now says what happens to it: it is sent to the client with the message by `toJSON()` and `toResponse()`, so it must never hold secrets or server internals.

  `focusTrap()` no longer depends on the `focus-trap` package (or `tabbable`): the trap is built in, so the package has no runtime dependencies left. It comes up synchronously in the attach, so `preloadFocusTrap()` is gone; delete any call to it. `FocusTrapOptions` now lists only the options it supports: `enabled`, `oninit`, `initialFocus`, `setReturnFocus`, `returnFocusOnDeactivate`, `escapeDeactivates`, `clickOutsideDeactivates`, `allowOutsideClick` (a boolean), `onDeactivate`, `onPostDeactivate` and `preventScroll`, with the meanings and defaults they had in `focus-trap`. Any other `focus-trap` option (`fallbackFocus`, `tabbableOptions`, `onActivate`, `delayInitialFocus` and so on) must be removed from the call. `oninit` now receives a `FocusTrapHandle` with `active` and `deactivate()` only. Initial focus and focus return still happen a tick after the trap comes up or down, Tab still wraps at the ends, focus that lands outside is brought back, and a trap opened inside another (a Popover in a Modal) still takes over and hands back when it closes.

  `prepareSql()` (the `sql` tagged template) now types its values as `unknown[]` instead of `any[]`, so `SqlPreparedQuery['values']` is `unknown[]`: code that read a value from it as a specific type needs a cast or a check.

## 1.7.0

### Minor Changes

- 0475738: The routes of the database, auth, billing and image handles no longer send the text of a server failure to the browser. From status 500 up the answer is "Something went wrong on our side. Try again in a moment." with the status and code, and the error itself goes to the server log with the package's name in front. Below 500 the message and code are the ones that were thrown.

  A request body that isn't valid JSON is a 400 (`invalid_json`, "The request couldn't be read.") in the auth, billing and database routes. In auth it was a 500.

  `@delightstack/utilities` exports what they use: `publicError(error, context)` for the answer and the log, `readJson(request)` for the body, and `SERVER_ERROR_MESSAGE`.

### Patch Changes

- 91e6bbe: A press in a BottomSheet that starts on something with its own drag no longer drags the sheet: a Range or a native range input, and anything with `touch-action: none` or a `data-no-drag` attribute. A `snap` set while the sheet is moving is where it goes once the move ends; before, it was lost.

  `sortable` with a `handle` drags as soon as a finger moves on the handle, without the hold it needs on an item. A tap on the handle is still a click.

## 1.6.0

### Minor Changes

- b483666: New: `formatDate`, `relativeTime`, `formatDuration`, `formatBytes`, `formatMoney`, `plural`, `slugify`, `clamp` and `escapeHtml`.

  `sortable` is rewritten without a dependency: other items make room as you drag, uneven rows and grids work, it scrolls near an edge, and Escape cancels. Its options are now `{ items, handle, enabled, onsort }`, and `onsort({ from, to, element })` is where you move the item in your data.

  Removed:

  - `selectable` (and the `selecto` and `dequal` dependencies)
  - `formatToString` and `nowString`: use the new formatters
  - `now`, which never updated: use `nowDate`
  - Unused helpers: `calculateHash`, `retryFetch`, `seededRandom`, `randomNumberGenerator`, `encodeWebsafeBase64`, `decodeWebsafeBase64`, `parseUrl`, `isQueryTruthy`, `isQueryFalsey`, `encodeContentDisposition`, `getOSFriendlyPath`, and the color conversions other than `colorHash`

## 1.5.0

### Minor Changes

- a3b6364: Fixes found while porting the components to Solid:

  - `onFocusWithin` reports focus moving in and out again (its delayed check ran without the element), and a check still pending at cleanup no longer runs.
  - `tooltip` stays on screen with the new text when its message changes while it shows, and a pending show finishes with the new text.
  - `onDragDropFile` keeps every file of a drop that mixes files and folders. The items were read after an await, when the browser had already emptied them.
  - `truncateText` shows text within the limit whole (the middle mode repeated it), cuts an odd limit to exactly that many characters, and starts from the full text when it runs again with new options.
  - Form: `data` and the submit are reactive when the app passes a plain object or no data at all. The form sets `novalidate` and reports native constraints (`required`, `type="email"`) as its own errors instead of the browser's popup.
  - ButtonGroup takes an `aria-label` for its group.
  - Popover: `close_on_escape_key={false}` keeps it open on Escape. Listeners and the tabindex it added are removed from the trigger they were added to, and a popover closed (or a focus that left) before its opening tick no longer shows.
  - ThemeToggle with `disable_auto` starts on light or dark instead of auto.
  - Alert calls `oncancel` once per cancel. Cancel, the backdrop and Escape each fired it more than once, and an app closing the alert no longer counts as a cancel.
  - Modal morphs out of `transition_target` on every open, not only the first.
  - CommandPalette returns focus to its opener when it closes before focus-trap has loaded.
  - ContextMenu closes on Escape when focus is outside the menu (after a right-click).
  - Select: arrow keys skip disabled options, picking an option keeps focus on the trigger, and the field is marked touched only after the pick is committed.
  - Radio, Range, Input, Checkbox, Toggle, Rating and Select read their Form value during the first render, so the server HTML already shows it. A checked radio, a slider, a filled field's label, a checkmark and a switch no longer animate into place on load.
  - Range: a vertical slider takes the room it draws in instead of overflowing.
  - Toggle with `label_position="start"` puts the label before the switch.
  - Input: a mask shows each typed key once, keeps the caret after a key typed mid-value, and Backspace over a literal removes the digit before it. The chip field asks the keyboard for an Enter key (Android showed "Next", which moved focus without a keydown) and reads a comma from the inserted text, so Android keyboards, pastes and IME input end a chip too.
  - Fieldset: a grid's columns shrink with the fieldset (`minmax(0, 1fr)`). A collapsible legend presses and ripples, and "Show more" hands focus to the legend instead of dropping it.
  - Steps dims a chevron pager that has nothing more to scroll. The rule never matched Button's inner button.
  - Pagination: the page buttons are keyed, so focus stays on the clicked page. At phone width the page size and info wrap onto their own lines and Prev and Next shrink to their arrows.
  - Button keeps an app's `style` font-size when it has no `size`. The size directive stripped it, which dropped Pagination's page-size font.
  - Breadcrumbs: the current crumb ellipsizes instead of the trail overflowing.
  - BottomSheet: a press holds the sheet still mid-move instead of fighting the drag, and a sheet pressed while closing finishes closing.
  - Ripples and pressed states for Rating stars, chip remove buttons (Input, Select), Select's clear button, FileUpload's remove button, Code's copy button, Toast's close button, interactive Avatars, AvatarGroup's "+N" and avatar links, DiffViewer's "Show unchanged lines" bar, and the Toggle track (which also gets a hover tint).
  - Table: rows whose group value is blank join "Other" instead of heading a group with an empty label. The export button and menu, group headers, the row expander and boolean cells get hover, press and ripple.
  - TableCellEditor commits a second edit when it stays open after the first (Enter on the last row), and its boolean toggle gets hover, press and ripple.
  - QR: the `downloadable` prop is gone. It rendered nothing since the built-in button was removed; call `triggerDownload()` instead.
  - Carousel keeps a custom item that has no `src`, `goToSlide` resolves the index the same way the rest of the carousel does, and the slide zoom starts once instead of twice.
  - Corkboard notes get a hover tint, a press and a ripple.
  - Chart: the intro animation plays to the end before its class comes off. With tooltips off the marks are no longer empty tab stops. The legend toggles press, ripple and ease their hover tint out.
  - Tree: the drop marker clears when a drag leaves a row, and Enter or Space from a clicked chevron or checkbox acts on the cursor's row. Rows and the Retry button ripple, Retry gets hover and press, and the chevron's hover tint eases out.
  - SplitPane: arrow keys step past snap points and Home/End reach the minimum and maximum. The expand buttons press and ripple.
  - Accordion: arrow keys skip the headers of an accordion nested inside an item.
  - Panorama: the loading overlay no longer picks up the global `.loading` spinner, the last view change of a drag is reported, and Home during a zoom or a fling lands on the start view. Hotspot markers press and ripple.
  - PDF: scrolling no longer jumps back a page. The toolbar buttons press and ripple.
  - List renders its `id`. ListItem: the menu button is named "More options", link rows close their menu, and a disabled link row doesn't navigate.
  - Video: a source that fails to load (a 404) shows the error overlay, and the chosen speed survives a quality switch. On a short player, taps on the control scrim reach the big play button, an open menu is no longer cut off by the player, and the settings menu is never wider than the player.
  - Gallery: a click on a tile's action button no longer reaches `onclick`, `favorite` stays on its item when an earlier item is dropped, a slider starts on the `slide` it was given, and the play button's label changes to "Pause Slideshow" while it plays.
  - Typewriter: under reduced motion, an `oncomplete` handler that reads state no longer reruns the component's effect until Svelte stops it.
  - Confetti: changing a prop while a cannon or rain runs no longer stops it.
  - Confetti: under reduced motion `onend` still fires. Nothing plays, so it ends at once.
  - Input: an autocomplete field asks the keyboard for an Enter key and ignores Enter while an IME composes. The chip field turns autocapitalize and autocorrect off, spellcheck off unless set, and carries `aria-invalid`, `aria-required`, `aria-describedby` and `aria-busy`. A digits-only mask brings up the numeric keyboard. Removing a focused file keeps focus in the file list. A native form reset puts the starting value back in the field.
  - Select: Space opens the list and picks the highlighted option (a space in a type-ahead stays part of it). Focus leaving closes the list and marks the field touched, also when it passes through without opening. The search field takes focus within the tap, so a phone opens its keyboard, asks for an Enter key and ignores Enter while an IME composes. The trigger carries `aria-required`, and a native form reset goes back to the starting value.
  - Form: a second submit while an async schema validates no longer validates and submits twice.
  - CommandPalette: its shortcut works when another palette with a different shortcut, or none, mounts after it. The input asks for a "Go" key and ignores Enter while an IME composes.
  - Checkbox, Toggle, Radio, RadioGroup, Range, Rating and FileUpload go back to their starting value on a native form reset.
  - Range: a touch drag from the track works (it was cancelled by the page scroll), a swipe that scrolls the page past a slider leaves it alone, a vertical slider drags by touch, a drag commits once, two thumbs on one value can both move off it, and a track press focuses the thumb it moved without a focus ring.
  - Rating: a tap no longer leaves the hover preview showing, and a click focuses the slider instead of a hidden star button.
  - FileUpload: a plain form posts the picked files. The input was emptied after each pick.
  - Toast: a tap no longer expands the stack and pauses the countdowns, and a loading toast no longer picks up the global `.loading` styles.
  - Popover: a click into a field outside an open click popover keeps the focus there (the focus trap pulled it back during the close animation), and reopening it mid-close focuses the first item. A trigger inside a fixed element added after the portals opens its panel beside it, not at the bottom of the page. A left or right popover too wide for a phone shifts to stay on screen.
  - Tabs: a row too long for its container scrolls sideways, with no scrollbar and eased fades at the edges, instead of widening the page, and brings the active tab into view.
  - Steps: a click, Enter or Space on a step keeps focus on that step instead of dropping it to the page.
  - Breadcrumbs: in a narrow container the crumb before the current page truncates first, then folds into the menu, and the current page gives way last.
  - Pagination: with no items the info reads "Showing 0–0 of 0".
  - `truncateText` treats text the app changes later as the new full text. Svelte wrote it to the text node the cut had replaced, so it never showed.
  - Hover styles apply only on devices that hover (`@media (hover: hover)`), so a tap no longer leaves a hover tint behind: Button, CommandPalette, ThemeToggle, Toast, Checkbox, Radio, Fieldset, FileUpload, Input, Select, Range, Tabs, Steps and Pagination.
  - TableCellEditor: the phone keyboard shows a Done key, and a cell with its own suggestions turns off the browser's autofill. A select whose menu opened by typing keeps the typed option highlighted, and a custom editor gets focus when it opens.
  - Table: a shift-click after a sort selects from the row clicked before, wherever the sort moved it. Shrinking the data under a deep virtual scroll shows the rows that are left (it showed none), and a window-scrolled virtual table no longer grows past its rows. The export menu closes on Escape, with focus back on its button, and on a press outside it. The checkbox, grip and expander columns keep their width at phone size (the checkbox column shrank to 12px).
  - Tree: a lazy node whose load brings no children becomes a leaf. A chevron or checkbox click hands focus to the tree instead of leaving it on a hidden button, and after the app closes the branch holding the cursor, the arrow keys go on from the nearest open row instead of the first.
  - ListItem: wrapped text lines up at the start, and link rows show the focus ring.
  - Carousel: shrinking the items past the shown slide shows the last one. Moving on from a PDF slide no longer throws (the slide's own transform was read as a page). Space plays or pauses a video slide that has already loaded, and embeds no longer get `allowfullscreen`.
  - Gallery: the lightbox is a modal dialog (`role="dialog"`, `aria-modal`), and the inline slider a labelled region. A tile's hover shadow and tint snap in and fade out.
  - Image: the fallback icon carries the image's alt text as its label.
  - PDF: a `page` above 1 at load is the page shown. Zooming keeps the reading place, and pages that were still drawing when the zoom changed are drawn again at the new size. The page box asks for a number pad with a Go key, the search box for a Search key, and Enter while an IME composes no longer searches.
  - Video: focus stays in the player after the big Play button goes. The speed and quality menus close on Escape and on Tab, move with the arrow keys, Home and End, and hand focus back to their button after a pick. The big Play button no longer covers an error. A new `src` loads and clears the old error. A tap while the controls are hidden only shows them.
  - AvatarGroup: revealing the hidden avatars from the keyboard keeps focus in the group.
  - Calendar: one tab stop for the days. Time slots wrap below the grid when the calendar is too narrow for both.
  - Chart: the tooltip stays inside the plot. Hiding a series with an index past the data no longer counts toward the visible series.
  - Code: copy does nothing (and doesn't throw) where the Clipboard API is missing.
  - Comparison: a vertical swipe scrolls the page instead of moving the divider. Touch drags it only sideways, a tap places it, and the handle takes a drag in any direction. ArrowUp moves a horizontal divider the same way as ArrowRight, and a vertical comparison sets `aria-orientation`.
  - DiffViewer: a long token (a URL) wraps instead of widening the table.
  - Expand: open content no longer clips the focus rings and shadows at its edges.
  - SplitPane: a collapsed pane is inert, so Tab no longer reaches its links.
  - Timeline: a loose date string ("Jan 10") shows as given instead of with a year the browser made up, and a date-only ISO string shows its own day instead of the day before west of Greenwich. Focus moves to the other scroll button when the focused one goes away.
  - Typewriter types and deletes whole characters, so an emoji, a flag or an accented letter never shows half-typed. Under reduced motion `onstart` fires before `oncomplete`.
  - Hover styles apply only on devices that hover in Table, TableCellEditor, Tree, ListItem, Avatar, AvatarGroup, Calendar, Chart, Code, Comparison, DiffViewer, SplitPane, Timeline, Accordion, Corkboard, Panorama, PDF and Video.
  - Table: an auto-fit (double-click, Enter or Home on a resize handle) reports the width it lands on through `oncolumnresize`. The resize handles carry the column's width (`aria-valuenow`) and minimum (`aria-valuemin`). The export menu moves with ArrowUp, ArrowDown, Home and End, wrapping, and the arrows on its button enter it. The grid is `aria-busy` while it shows its skeleton.
  - TableCellEditor: a number cell asks for the text keyboard, since iOS's decimal pad has no minus key. Picking an option with the pointer saves it and keeps focus in the cell with the menu closed, instead of closing the edit and dropping focus on the page.
  - Tree: collapsing a lazy node while its children load keeps it closed when they arrive and stops the spinner. A second ArrowRight while it loads no longer cancels the open. A tap no longer leaves a row's hover look behind.
  - Select: a tap no longer leaves the highlight on the tapped option. The first arrow key in a panel that just opened steps from the selected option, and an arrow that opens the panel starts on the selected option.
  - Modal: focus moves into the dialog as it opens, onto an element marked `autofocus` or else the dialog itself (no focus ring, no phone keyboard). It stayed on the button behind it.
  - Focus goes somewhere sensible when an overlay, Callout or Toast closes: back to the opener while it can take focus, else where the menu or popover that held the opener sends it, else the nearest control after the opener's place, then before it. A Callout with no opener uses its own place and a Toast the next toast. It fell to `<body>`. The rule is `noteFocusReturn` in `@delightstack/utilities`, and `focusTrap` uses it.
  - `focusTrap` returns focus without a focus ring when a pointer closed the trap (closing the Gallery lightbox by a click, say). Chrome showed one whenever a key had been pressed earlier.
  - Pagination's page-size menu opens on the current size, so the arrow keys go on from there. A ListItem with `active` marks its control `aria-current="true"` (rows with `item_selected` keep `aria-selected` instead), and a click-opened Popover opens on the control marked current.

- 22e5232: `lockBodyScroll()`: locks page scrolling behind an overlay until every holder has released it.

## 1.4.1

### Patch Changes

- 6bfd061: focusTrap: the focus-trap code now loads on first use, so it is out of apps' startup bundles. New `preloadFocusTrap()` warms it ahead of time, and `oninit` fires once the trap is created, which on a cold first attach is after the load.

## 1.4.0

### Minor Changes

- 6e97deb: utilities: `createDevRpcHandler(request, bindings, env)` now takes the worker env as a third argument and answers 404 unless `env.DEV` is `true` or `'true'`; pass `env` and set `DEV=true` in `.dev.vars` to keep the local RPC bridge working. `DelightError` no longer imports zod: it recognises Zod errors by shape, and `parseSchema` accepts any schema with a `parse` method (zod is no longer a dependency). `generateID` and `generateTimestampID` use `crypto.getRandomValues` with unbiased selection (falling back to `Math.random` only where the platform refuses it, such as a Cloudflare Worker's module scope), and timestamp IDs never sort before an earlier ID from the same process. The `tooltip` attachment now shows on keyboard focus (`:focus-visible`, including focus inside a wrapper host), hides on blur and Escape, describes its host with `aria-describedby` only while showing (on the single control inside a role-less wrapper), and names only an unnamed button or link with `aria-label`, so a labelled input keeps its label. `mutationObserver` observes children, attributes and text by default (it threw before), accepts `options`, and debounces for real. Also fixed: `hexToRgb` for `#rgb`/`#rgba`/`#rrggbbaa`, the OKLCH to RGB round trip, `parseUrl` keeping an explicit `http://`, `encodeWebsafeBase64` with non-Latin-1 text (now UTF-8; `decodeWebsafeBase64` falls back to one character per byte for data that isn't valid UTF-8, so binary and older Latin-1 values still decode), `ripple` on the Space key, `fitText` re-arming its observers, `truncateText` working on text instead of HTML, `onDragDropFile` calling `onDrag(true)` when the target changes, reading folders past 100 entries, and drawing its indicator with existing tokens.

  styles: `global.css` no longer references the undefined `--link` variable.

  components, presence: `.svelte` subpath exports now carry a `types` condition; components no longer lists a nonexistent `src/lib` in `files`.

  images: drop the unused `zod` dependency.

## 1.3.3

### Patch Changes

- 9c89d53: focusTrap activates even when its container has no tabbable node yet: the trap falls back to the container itself, so the Gallery lightbox (and Modal, Popover, CommandPalette) now trap focus, close on Escape and return focus to the trigger. Activation failures are reported instead of swallowed. Gallery lightbox takes initial focus.

  renderHTML gives headings an `id` from their text (`heading_ids` option, default on) and exports `slugifyHeading()` so consumers can build matching anchors.

## 1.3.2

### Patch Changes

- 0964acc: `createDevHandle` no longer crashes prerenderable routes in dev. adapter-cloudflare gives a route with `prerender = true` a stand-in `platform.env` whose bindings are getters that throw, and assigning the bridge over a getter-only property threw `Cannot set property AUTH of #<Object> which has only a getter`, so every prerendered page returned a 500 under `vite dev`. Those bindings are now left alone; a prerendered route never reaches a Durable Object.

## 1.3.1

### Patch Changes

- 8a84565: Tooltips sit on `--layer-tooltip` (700) instead of a fixed `z-index: 100`, so a tooltip on a control inside a popover, modal or drawer, or on the button that opened one, is no longer drawn behind the panel.

## 1.3.0

### Minor Changes

- 3112675: `createDevHandle` now replaces the listed Durable Object bindings by default (`override` defaults to `true`). When the server worker is running, wrangler's dev registry gives `getPlatformProxy()` its own stubs for cross-script DO bindings. Miniflare can't pass a thrown error back through those stubs: it fails `assert(typeHeader === "Promise")`, so a wrong password or any other `DelightError` crashes instead of returning its status. Under the old `false` default the HTTP bridge silently stood aside whenever those stubs existed. **Migration:** nothing to do if your DOs live in a separate worker. To keep a binding the platform proxy supplies and the bridge can't serve, leave it out of `bindings` or pass `override: false`.

## 1.2.2

### Patch Changes

- 8d69525: Every relative import in the built `dist/` is now a complete ESM specifier.

  The source files imported their siblings the way a bundler lets you — `from './error.helper'`,
  `from './helpers'`, `from './auth.client.svelte'` — and `svelte-package` copies specifiers
  through untouched, so the published `dist/` inherited them. Vite, esbuild and Rollup resolve
  those by probing for extensions and `index` files; Node's ESM loader does not. So the packages
  worked in every bundled context and failed the moment plain Node imported them — a SvelteKit
  SSR render step, a Vitest file that had not inlined the dependency, a one-off script — with
  `Cannot find module`.

  Relative specifiers now carry `.js` (a `.svelte.ts` rune module is `./x.svelte.js`), and
  directory imports name their `index.js`. `scripts/check-dist-specifiers.mjs`, wired into the
  root `build` and `test`, walks every `packages/*/dist/**/*.js` and fails the build on an
  incomplete relative specifier, so this cannot come back. No public API changed.

## 1.2.1

### Patch Changes

- 2721e99: `DelightError.from()` now reads `status`, `code`, `detail` and `errors` off a plain `Error` that carries them as own properties. That is what a `DelightError` thrown inside a Durable Object or service binding looks like after the Workers RPC hop: the prototype is gone but the properties survive. Before, every such error normalised to a 500, so a wrong password answered `500` with the right message, a 404 from a DO method became a 500, and Sentry filled with 5xx reports for ordinary client errors.

## 1.2.0

### Minor Changes

- a3e0a38: Add `generateSortKey(before, after)` for fractional indexing, and a `length` option to
  `generateTimestampID()`.

  `generateSortKey` returns a plain string that sorts strictly between its two neighbors under
  ordinary string comparison, so an ordered list can be reordered by writing one row instead of
  renumbering every row after it. `generateSortKey()` gives the first key, `generateSortKey(key)`
  appends, `generateSortKey(null, key)` prepends, and `generateSortKey(a, b)` inserts between. Keys
  are a base62 integer part with a self-delimiting magnitude marker plus an optional base62 fraction,
  so appends and prepends stay short (10,000 of either stay at 4 characters) and only repeated
  insertion at the same position grows them. Invalid or out-of-order input throws a `DelightError`.

  `generateTimestampID({ length })` shortens or lengthens the ID (default 20, unchanged). The first 8
  characters remain the base62 timestamp so IDs of different lengths still sort chronologically
  against each other; the remainder is random. A length below 10, or a non-integer, throws a
  `DelightError`.

## 1.1.0

### Minor Changes

- d86752e: v2 simplification: one reactive handle API, zod removed, and a much smaller surface.

  **Client — three reactive handles replace five overlapping read APIs.** `db.get(type, id)` returns a cached reactive `EntityHandle` (`.value`, `.status`, `await .load()`), `db.entity(type, id)` stays the editing wrapper (now with `.load()` returning the entity and a `status` getter), and `db.list(type, query)` returns a reactive `ListHandle` — the merger of the old `db.list` and `db.watch` — with live `results`/`docs`/`count`/`has_more`/`mode`, a live `query`, `loadMore()`, and one-shot `await .load()` that also works on SSR. Removed: `db.watch` (`DatabaseWatch`), `db.read` (`EntityReader`), `EntityState.from`, `markHydrated`, the worker RPCs `getSearchMode`/`isSynced` (every result now carries `mode: 'client' | 'server'` — the live routing decision, per result), and `SearchResult.elapsed`. `WatchStatus` is renamed `HandleStatus`. The old `$derived(await db.get(id))` pattern becomes `db.get(id).value` or `$derived(await db.get(id).load())`.

  **Schema — zod is gone.** Validation is in-house and dependency-free; `parse()` behavior is unchanged except failures now throw `DelightError` (status 400, `issues` attached) and format checks compose with `min`/`max` (zod silently dropped a `min` when a format replaced the base schema). The zod-passthrough builder methods (`endsWith`, `transform`, `refine`, `gte`/`lte`, `prefault`, `multipleOf`, …) are deleted — `.check(fn)` is the custom-validation escape hatch and `.step(n)` sets the form step. `table()` now takes 2 generic parameters instead of 12, `Database.Table` is the one table type (`Database.AnyTable` remains as a deprecated alias), and `config.table_definition` is a plain `Record<string, string>`.

  **Server.** `createDatabaseHandle` supports only the `tables` + `hooks` mode (`tables` is required); `defineRoute` and the `routes` array are removed, and the sync endpoint is POST-only. `DatabaseSyncRequest` drops the top-level `start_updated_at`/`end_updated_at`/`limit` — ranges and limits are per-entity in the `entity` map (still one request for any number of entity types; `config_version` is now optional). The batch array overload of `DatabaseServer.get()` is removed, as are the never-read `event.user_id` fields on transaction operations. `SqlServer` moved into `@delightstack/auth` (it was auth-private in practice); `@delightstack/database` keeps `prepareSql`/`SqlTaggedTemplate`.

  **Websocket.** `EntityChangedMessage.user_id` is removed and `entityChanged` is now `(action, entity_type, id, data?, sparse?)` — the `user_id` slot was never populated.

  Internals: the search subsystem's three engines now share `core/pipeline.ts`/`core/dictionary.ts`/`core/schema_fields.ts` (golden vectors unchanged — behavior is frozen), and roughly 5,600 net lines were deleted across the packages.

  **DX round (same release).**

  - **Root entry is schema + types only.** `@delightstack/database` no longer re-exports `/server` — import `createDatabaseHandle` from `@delightstack/database/server`. The unused `./schema` export is removed. A schema-only import can no longer drag the SvelteKit handler into a worker/client bundle.
  - **`prepareSql`/`SqlTaggedTemplate`/`SqlPreparedQuery`/`SqlQueryFn` moved to `@delightstack/utilities`** (re-exported from `@delightstack/database/server` for compatibility). `@delightstack/auth` now depends only on utilities — not on the database package.
  - New **`DatabaseStub<Config>`** type: the async RPC projection of `DatabaseServer`, so a Durable Object stub can be cast once at the boundary (`event.locals.db`) and stay fully typed everywhere — no more hand-written `unknown`-typed RPC interfaces in `app.d.ts`.
  - New **alarm registry**: `DatabaseServer.registerAlarm(name, fn)` + a base `alarm()` that runs every registered handler with per-handler error isolation. `imageProcessing()` and `aiProcessing()` self-register, so subclasses no longer hand-write an `alarm()` fan-out. New `DatabaseServer.instanceName(ctx)` (static) and `this.instance_name` recover the `idFromName()` key without casting `ctx.id`.
  - **Typed database ↔ websocket contract.** `DatabaseBroadcast`, `DatabaseClientHooks`, and `DatabaseEntityChange` are exported from the database root; `WebsocketServer` `implements DatabaseBroadcast` and `WebsocketClient.databaseHooks()` returns `Required<DatabaseClientHooks>` (websocket gains a type-only dependency on database; `EntityChangeEvent` is now an alias of `DatabaseEntityChange`). Drift between the packages is now a compile error.
  - **`foreignKey` accepts the referenced table object** (`table: organizationTable`) as well as its name string — a typo'd reference becomes a compile error.
  - `@delightstack/ai`: the `ws` option is now the minimal `AiBroadcastChannel` (`broadcast()` only), satisfied by a `WebsocketServer` DO stub directly — no more `as unknown as WebsocketServer` at the call site. The AI tables also stop declaring `created_at`/`updated_at` (auto-managed epoch-ms numbers in v2; the old datetime-string declarations threw at table-definition time).

  **Follow-up round (same release).** `ListHandle.results`/`docs` renamed to `hits`/`items` (`SearchResult.docs` → `items`; hit objects keep `{ id, score, document }`). `createDatabaseHandle`'s `sync` option now defaults to `true`. `and`/`or`/`not`/`$derived` are reserved field names (compile-time + runtime errors — they collide with the where-clause grammar and the internal derived-values store). `sparse: false` routes client queries to the server automatically, and `source: 'client'` combined with it is an error like `vector`. Validation gained a coercion stage shared by `parse()` and the form standard schema (previously the form path was strict where `table.parse` was liberal): `Date` → epoch ms for `number()` fields (including `created_at`/`updated_at`) or ISO text for `.date()`/`.time()`/`.datetime()` fields, `URL` → `.href` for `.url()` fields, whole numeric strings → numbers, `'true'`/`'on'`/`'false'`-style tokens → booleans, typed arrays → plain `vector()` arrays, and `{ latitude, longitude }` → `{ lat, lon }` geopoints — ambiguous conversions (JSON strings, ISO text into plain number fields) are deliberately not attempted, and unformatted string fields still reject `Date`s. Several builder methods returned as in-house implementations: `startsWith`/`endsWith`/`includes`, the transforms `trim`/`toLowerCase`/`toUpperCase`/`normalize` (run before validators, in declaration order), and exclusive bounds `gt`/`lt`; `.step(n)` now validates divisibility (decimal-safe) in addition to setting the form step attribute. New `db.signOut()` wipes all locally persisted data (IndexedDB entity cache, sync cursors, and search index) with freeze-then-wipe semantics — no UI repaints between the call and the app's navigation — `init()` after sign-out restores a working client. `DatabaseClient`'s lifecycle booleans are consolidated into **`db.status`** (`'idle' | 'initializing' | 'ready' | 'signed_out'`) — `initialized`, `hydrated`, and `signed_out` are removed (`hydrated` is now internal); the `syncing`/`synced` booleans remain.

## 1.0.1

### Patch Changes

- 0c92f48: Type-level fixes so consumer apps typecheck cleanly: the database schema's `Table` constraint no longer degenerates into an impossible `table_definition` union when a field generator's shape is `any`, and `StringFieldInputType` now matches the runtime (`tel` / `datetime-local` instead of `phone` / `datetime`); stripe's `PlanDefinition.entitlements` accepts `readonly string[]`; the images and ai request handles and utilities' `createDevHandle` are now generic over the event so they compose with SvelteKit's `Handle` without casts; the editor package no longer emits an `Editor` component export shadowed by the `Editor` class type (which made the component import type-only for consumers).

## 1.0.0

### Major Changes

- 8420739: First stable release (1.0.0). The DelightStack packages now version together at a coordinated, stable 1.0. This bump declares the public API of each package stable; individual packages may not have changed since their previous release.
