---
'@delightstack/components': patch
---

CommandPalette finds what was typed instead of commands whose long description happens to contain its letters in order. A description matches only as a whole, a keyword or category as a whole or from the start of a word (`kbd` finds `keyboard`, `dm` finds `dark mode`), and a title by its letters in any place. Titles rank above keywords, and keywords above descriptions; letters scattered over a title rank last.
