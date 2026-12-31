---
'@delightstack/images': patch
---

`createImageHandle`: a request for a picture that is still being processed waits for it, for up to a minute, instead of answering "Image not found". A page that shows a photo seconds after its upload no longer keeps that box until it is reloaded.
