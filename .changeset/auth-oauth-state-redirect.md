---
'@delightstack/auth': patch
---

The signed OAuth state is UTF-8 encoded like the session claims, so a Google sign-in whose redirect or sign-up name holds text outside Latin-1 no longer fails. `safeRedirect` refuses control characters and backslashes anywhere in the path, and returns the path the way a browser would resolve it on the same origin (non-ASCII percent-encoded, so it fits in a Location header).
