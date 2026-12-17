---
'@delightstack/editor': patch
---

- Requires `prosemirror-view` 1.44.4 or later (with `prosemirror-transform` 1.13 and `prosemirror-model` 1.25.13, which it needs). Versions before 1.42.3 let pasted HTML run script (GHSA-c8x8-7fp4-3x9w).
- Code highlighting updates only the code block an edit changed, instead of rebuilding every block's decorations on each keystroke.
