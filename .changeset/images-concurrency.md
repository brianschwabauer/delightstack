---
'@delightstack/images': minor
---

`imageProcessing()` works on three pictures at once instead of one, each on a container instance of its own. `concurrency` changes the number; keep it at or below the container's `max_instances`. All databases of an app share the same instances. An instance that can't start doesn't cost its picture a try, and files too large to hold in memory together take turns.

An alarm that runs while another upload is still being stored leaves that upload alone. It used to find no file and delete the new record. Pictures that an interrupted alarm left at `processing` are picked up again without waiting for the next upload.
