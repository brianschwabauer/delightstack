---
'@delightstack/components': patch
---

Popover: the arrow is one SVG shape stroked once along its outer edge, and its fill overdraws the panel border under its mouth, so no seam or hairline crosses it at any device pixel ratio. A popover that is a `List` takes its squircle corner from its rows (outside = inside + gap), so the corner row's highlight runs parallel to the panel.

Modal: the panel and backdrop take `margin: 0`, so a modal declared inside flowed content (a prose `> * + *` margin) no longer opens a strip of page above the backdrop.
