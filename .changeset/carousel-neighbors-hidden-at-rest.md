---
"@delightstack/components": patch
---

A Carousel no longer shows a thin line of the next or previous slide at its edges when its box sits at a fractional pixel position. At rest only the active slide is drawn; the neighbors still show while you drag, while a slide or fade transition runs, and while the slides spring back after a short drag. Known limit: with `animation="zoom"` (the Gallery slideshow) the neighbors stay drawn, so the line can still show there.
