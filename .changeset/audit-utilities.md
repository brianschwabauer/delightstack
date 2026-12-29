---
'@delightstack/utilities': major
---

New `thumbHashToDataURL(hash)` decodes a ThumbHash to a PNG data URL, byte-for-byte the same as the `thumbhash` package's function of that name, so a package that only shows placeholders no longer needs that dependency.

`ripple()` now removes its ripple element once the fade has had time to finish, even when no `transitionend` arrives. Before, under `prefers-reduced-motion` (where the global stylesheet makes every transition 0s), each press left an empty `div` behind in the element.

`DelightError.from` accepts a status only when it is an integer from 400 to 599 (a numeric string such as `"404"` is converted); anything else becomes 500. Before, `from({ status: 0 })` or `from({ status: 1000 })` made `toResponse()` throw a `RangeError`, and a success status could be copied onto an error.

`DelightError.from(new Error(message))` reads JSON out of the message only when it holds a `DelightError.transferable()` envelope (text a runtime puts in front of it, such as an error name, is still skipped). Before, everything up to the first `{` was dropped and whatever followed was parsed, so `new Error('Upstream said {"status":200}')` turned into "Unknown error" with status 200. `DelightError.from('some string')` reads the string as a serialized error only when the whole string is one JSON object; any other string is the message as written. `DelightError.from(DelightError.transferable(...))` now returns the unwrapped error, with the original message, instead of the instance whose message is the JSON envelope.

The `detail` field's doc comment now says what happens to it: it is sent to the client with the message by `toJSON()` and `toResponse()`, so it must never hold secrets or server internals.

`focusTrap()` no longer depends on the `focus-trap` package (or `tabbable`): the trap is built in, so the package has no runtime dependencies left. It comes up synchronously in the attach, so `preloadFocusTrap()` is gone; delete any call to it. `FocusTrapOptions` now lists only the options it supports: `enabled`, `oninit`, `initialFocus`, `setReturnFocus`, `returnFocusOnDeactivate`, `escapeDeactivates`, `clickOutsideDeactivates`, `allowOutsideClick` (a boolean), `onDeactivate`, `onPostDeactivate` and `preventScroll`, with the meanings and defaults they had in `focus-trap`. Any other `focus-trap` option (`fallbackFocus`, `tabbableOptions`, `onActivate`, `delayInitialFocus` and so on) must be removed from the call. `oninit` now receives a `FocusTrapHandle` with `active` and `deactivate()` only. Initial focus and focus return still happen a tick after the trap comes up or down, Tab still wraps at the ends, focus that lands outside is brought back, and a trap opened inside another (a Popover in a Modal) still takes over and hands back when it closes.

`prepareSql()` (the `sql` tagged template) now types its values as `unknown[]` instead of `any[]`, so `SqlPreparedQuery['values']` is `unknown[]`: code that read a value from it as a specific type needs a cast or a check.
