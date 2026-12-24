---
'@delightstack/components': patch
'@delightstack/utilities': patch
---

A press in a BottomSheet that starts on something with its own drag no longer drags the sheet: a Range or a native range input, and anything with `touch-action: none` or a `data-no-drag` attribute. A `snap` set while the sheet is moving is where it goes once the move ends; before, it was lost.

`sortable` with a `handle` drags as soon as a finger moves on the handle, without the hold it needs on an item. A tap on the handle is still a click.
