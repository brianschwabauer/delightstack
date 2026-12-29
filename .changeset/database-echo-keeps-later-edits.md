---
"@delightstack/database": patch
---

An edit made while an earlier write to the same row is still being sent no longer flickers away. The server's answer to the earlier write replaced the local row, so creating a row and renaming it at once showed the old name again until the rename was answered, and a row created and deleted at once came back for a moment. The answer now has this device's unsent changes to that row applied on top of it.
