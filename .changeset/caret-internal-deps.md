---
'@delightstack/ai': patch
'@delightstack/auth': patch
'@delightstack/components': patch
'@delightstack/crdt': patch
'@delightstack/database': patch
'@delightstack/editor': patch
'@delightstack/images': patch
'@delightstack/mcp': patch
'@delightstack/presence': patch
'@delightstack/stripe': patch
'@delightstack/websocket': patch
---

Depend on other delightstack packages by caret range instead of an exact version, so an app gets one copy of each (one `DelightError` class, so `instanceof` checks work across packages).
