---
'@delightstack/components': patch
---

Popover, Modal, CommandPalette, BottomSheet and Gallery load the focus-trap code while the page is idle after they mount instead of at startup, so the first open still traps focus straight away.
