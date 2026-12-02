---
'@delightstack/images': patch
---

`createImageHandle` passes R2 a plain conditional instead of the request's `Headers`. A `Headers` object can't cross the platform proxy that serves R2 in `vite dev` and prerendering, so since 1.2.0 every image there failed with "Cannot stringify arbitrary non-POJOs". Production Workers were unaffected.
