---
'@delightstack/components': patch
---

FileUpload's `onselect` gets the files just picked or dropped. It got every file chosen so far, so an app that uploads what it is handed uploaded the first pick again with the second. The whole list is in `bind:files`.
