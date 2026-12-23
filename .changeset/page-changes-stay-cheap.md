---
"@delightstack/components": patch
---

A page that changes all the time (a canvas being dragged on) no longer pays for `Modal`, `CommandPalette` and `Input` being loaded: their `:has()` rules had the browser search the whole document again after every change. An open `Modal` or `CommandPalette` now locks page scrolling with `lockBodyScroll`, as `BottomSheet` and `Gallery` do.
