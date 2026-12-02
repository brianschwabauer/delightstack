---
'@delightstack/utilities': patch
---

focusTrap: the focus-trap code now loads on first use, so it is out of apps' startup bundles. New `preloadFocusTrap()` warms it ahead of time, and `oninit` fires once the trap is created, which on a cold first attach is after the load.
