---
'@delightstack/components': patch
---

Image placeholders are decoded with `thumbHashToDataURL` from `@delightstack/utilities`, so `thumbhash` is no longer a dependency.

`createMatrix()` from `@delightstack/components/media` now returns `DOMMatrix` instead of `any`.
