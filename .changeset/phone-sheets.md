---
"@delightstack/components": minor
---

Dialogs, sheets and menus on a phone:

- A small `Modal` is a bottom sheet on a phone: as tall as its content, up to two thirds of the screen. It slides up from the bottom edge, a swipe down closes it the way the close button does, and it stays above the on-screen keyboard. One with more in it, or with a `height`, fills the screen as before. An `alert-modal` stays a card.
- A `Modal` or `Alert` opened over another dialog dims that dialog too, at every width, and a press on it only closes the one on top.
- On a phone, buttons placed straight in a `Modal` footer fill its width: one takes the line, two share it.
- `BottomSheet` has `scroll_in_place`: the content scrolls at every snap point instead of moving the sheet to its full height first. A let-go sheet settles on the snap point nearest to where it was heading, a slow pull needs about 60px to count, and a row that scrolls sideways inside the sheet keeps a finger that drifts up or down.
- A finger or pen outside an open `Popover`, `ContextMenu`, `Select` or `DatePicker` only closes it, and doesn't press what is under it. A mouse works as before.
- Android's Back closes a `Modal`, `Alert` or `BottomSheet` the user can dismiss, instead of leaving the page.
- `Button`: an `onclick` promise that resolves to `false` shows no checkmark, and a button that is waiting for the page to load is no longer grayed out. It is still disabled until then, with the disabled cursor and no hover. The arrow of a button with a `dropdown` now waits the same way; a press on it before that was lost.
- `Toggle`: a long label wraps beside the switch instead of dropping below it.
- `HelpTip`: near the edge of a phone its tip keeps its own width and shifts to fit, instead of being squeezed.
