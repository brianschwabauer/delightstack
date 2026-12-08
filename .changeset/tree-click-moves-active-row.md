---
'@delightstack/components': patch
---

Tree: a click makes its row the active one (`aria-activedescendant`, the bindable `focused`). Focusing the tree by pointer made the first row active and a click never moved it, so keys that act on the active row (an app's Delete, the arrow keys) started from the first row instead of the clicked one.
