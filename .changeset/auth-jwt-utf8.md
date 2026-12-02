---
'@delightstack/auth': patch
---

Session JWTs now encode their claims as UTF-8 before base64url. Previously a user name outside Latin-1 (e.g. "Łucja", "Nguyễn", CJK, emoji) made sign-up and name changes fail with "btoa() can only operate on characters in the Latin1 range". Decoding still accepts tokens minted by older versions.
