---
'@delightstack/components': major
---

Input: picking a suggestion now puts the option's `value` in the field, as a native `<datalist>` does. `bind:value`, the Form value, the submitted value and `onchange` all get `value`; `label` is only the text the suggestion list shows. Before, the field, `bind:value` and the Form got the label while `onchange` got the value. If your options pair a code with a name (`{ value: 'nyc', label: 'New York' }`) and you want the name in the field, make the name the `value`. In number mode `onchange` now receives the number, not the option's string.

Form: reset and the dirty check no longer go through JSON. A Date in `data` comes back as a Date with its original time after a reset (it used to come back as an ISO string, which DatePicker showed as empty), a Date changed to another time makes the form dirty, and Files survive a reset.

HelpTip: the `?` button is now described (`aria-describedby`) by a hidden copy of the help text, so screen readers announce the explanation on focus. Before, they heard only the label, since the popover is portaled to the end of the page and focus never moves into it.

Form: a File in the starting `data` no longer makes the form dirty from the start or after every reset. The form keeps its starting values by reference except plain objects, arrays and Dates (which it copies), so the File you passed in is the same File after a reset, and choosing a different File still makes the form dirty. A function in `data` no longer throws.

HelpTip: the copy of the help text that describes the button carries the `hidden` attribute. Links in a help snippet no longer get a second, invisible tab stop, and screen readers in browse mode no longer read the text twice; the button's description is unchanged.

Modal, CommandPalette, Popover, BottomSheet and Gallery no longer call `preloadFocusTrap` from `@delightstack/utilities`, which no longer exists now that its focus trap is built in and made as the overlay opens. They threw `preloadFocusTrap is not a function` on mount. Nothing to change in your app.
