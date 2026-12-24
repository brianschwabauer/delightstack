---
'@delightstack/images': patch
---

A picture that can't be processed because of the file itself fails on the first attempt: `CORRUPTED_FILE`, `UNSUPPORTED_FORMAT`, `DIMENSIONS_TOO_LARGE`, `TOO_MANY_FRAMES` and `SVG_MALICIOUS` join `FILE_TOO_LARGE`. They were tried five times. A file that is cut off halfway is now `CORRUPTED_FILE`, and one the container has no decoder for (HEIC from an iPhone, PDF, camera RAW) is `UNSUPPORTED_FORMAT`; both were `INTERNAL_ERROR`. An `INTERNAL_ERROR` is written to the server log.

`ImageRecord` has `error_code`.
