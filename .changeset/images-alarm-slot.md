---
'@delightstack/images': patch
---

Processing no longer waits behind another subsystem's alarm. `scheduleAlarm` only armed the alarm when none was set for later, so a host's daily retention sweep (one shared slot) held every upload until it fired, and a re-arm inside a running alarm could be skipped and cleared. It now sets the alarm to now unconditionally, as `DatabaseServer`'s rebuild alarm does.
