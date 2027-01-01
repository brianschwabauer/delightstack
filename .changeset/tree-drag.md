---
'@delightstack/components': minor
---

Tree: a new drag. The row lifts from its press and the others slide apart to show where it lands. It works by touch, moves a multi-selection together (`ondrop` gets `nodes`), opens a closed branch it rests on, and `draggable="siblings"` keeps a node in its own list. `RowDrag`, `RowDragLayer` and `slideRows` are the same drag for a list of your own rows. Rows are no longer native HTML drags, so they can't be dragged out of the page
