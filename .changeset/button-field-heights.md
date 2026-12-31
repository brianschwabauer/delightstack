---
'@delightstack/components': patch
---

Button: `size` 0 to 3 uses the same font as an Input or Select of that size, so they are one height in a row. A size 0 button is 14px (it was 13px), and a sized button now shrinks with `data-density="compact"`.
