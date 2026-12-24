---
'@delightstack/components': patch
---

Android's Back closes an open Popover, button menu or context menu instead of leaving the page, innermost first, in browsers with `CloseWatcher`. A popover with `close_on_escape_key={false}` leaves Back alone.
