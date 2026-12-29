---
'@delightstack/images': major
---

Phone photos stored sideways with an EXIF orientation now get an upright ThumbHash and an upright avatar. The container turns a still picture upright once, before colors, ThumbHash, avatar crop and variants, so the placeholder has the same aspect ratio as the variants and the avatar crop no longer fails or comes out on its side. The compressed original strips or keeps metadata exactly as before.

A picture that fails for a reason other than the file itself (the container is unavailable, processing timed out) is no longer retried at once. It waits 10 s after the first failure, then 20 s, 40 s and 80 s, so a container rollout no longer fails every picture uploaded during it. The alarm is armed for when the next one is due, and never pushes back an earlier alarm set by something else. `retry(id)` still tries again at once.

`processImage()` (Mode 2) writes each file's variants to a folder named after its key without the extension: `uploads/a.jpg` now writes `uploads/a/default`, `uploads/a/thumbnail` and `uploads/a/original` instead of `uploads/default`, so two files in one folder no longer overwrite each other. Apps that read Mode 2 output by building keys themselves must add the file's name to the path; apps that use the returned `variants[].key` need no change.

The README Quickstart now matches the package: `ImageProcessorContainer` is imported from `@delightstack/images/worker`, there is no `alarm()` override (the integration registers itself), and images are shown with `toImageProps()` and `<Image>` from `@delightstack/components`.

`imageProcessing()` no longer takes a `storage` option: it arms the alarm through the database's `armAlarm()`, the same path the database's own alarm work uses, so the two can't overwrite each other's times. Remove `storage: ctx.storage` from your `imageProcessing()` call.

A failed picture's retry no longer moves an alarm that another part of the database armed for "now" ten seconds later. This comes with the matching `@delightstack/database` release; nothing changes in your app.

`imageProcessing()` now types its `db` parameter as `DatabaseServer<Record<string, Database.Table>>` instead of `DatabaseServer<any>`, and `defineImageTable()`'s `customFields` callback returns `Record<string, unknown>`; any `DatabaseServer` subclass and any custom-fields callback still fit, so nothing changes in your app.

`decodeThumbHash()` now uses the ThumbHash decoder in `@delightstack/utilities`, so the `thumbhash` package is no longer a dependency of the package (the container still uses its own copy to make the hashes).
