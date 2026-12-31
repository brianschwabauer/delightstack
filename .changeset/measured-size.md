---
'@delightstack/editor': patch
---

An uploaded image keeps the size measured from the file when the upload's result has none (the server is still processing it), so a page that shows it reserves its place. `width` and `height` of `UploadedImage` are optional.
