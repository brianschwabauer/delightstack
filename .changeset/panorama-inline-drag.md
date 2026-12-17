---
'@delightstack/components': minor
---

Panorama takes `wheel_zoom`. Off, the mouse wheel scrolls the page past the panorama, and a trackpad pinch or Ctrl + wheel still zooms. Fullscreen the wheel always zooms.

An inline Carousel's panorama slide can be dragged to look around. A sideways drag turns the view instead of changing slides, a vertical swipe still scrolls the page, and the wheel scrolls the page.

A panorama swiped quickly into view in a Carousel keeps drawing. It used to stop drawing for good, so dragging it seemed to do nothing.
