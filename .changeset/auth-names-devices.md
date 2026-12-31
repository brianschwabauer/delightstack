---
'@delightstack/auth': patch
---

`browser`, `os` and `device` on a request's meta and on every session `listSessions` returns are now filled in from the user agent, so a list of signed-in devices can say "Safari on iPhone". They were typed but always empty. Sessions saved before this get them too.
