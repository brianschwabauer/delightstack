---
"@delightstack/utilities": minor
---

`focusTrap`: focusing the container itself, or giving focus back when the trap ends, no longer scrolls the page. An element inside that takes focus is still scrolled into view. `preventScroll: false` scrolls in every case, as before, and `true` never does.
