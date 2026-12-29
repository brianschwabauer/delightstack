---
'@delightstack/components': patch
---

Carousel and the Gallery slider leave their hidden "Media Item n of m" status empty until they have items, so server-rendered HTML no longer says "Media Item 0 of 0" (Carousel) or "Media Item 1 of 0" (Gallery). The status element itself is still rendered.
