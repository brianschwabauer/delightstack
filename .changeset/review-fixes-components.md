---
'@delightstack/components': minor
---

Fixes from the review:

- PDF: Download works when the file was passed as bytes (pdf.js took ownership of the buffer).
- Table: a row with nested data selects when `selected` is bound to `$state`. Rows match by `row_key` when one is set, then by structure.
- BottomSheet and Gallery: swapping one overlay for another no longer leaves the page scrollable under the new one, or locked once both close. They share a counted lock (`lockBodyScroll` from utilities).
- Form: reset (the reset button or `reset_on_submit`) puts back controls bound to the app's own state (`bind:value`, `bind:checked`), not only the fields bound to `data`.
- Select: options render only while the dropdown is open (and through its close animation), so a closed Select with thousands of options no longer keeps thousands of elements in the page.
- Button: Popover loads only for a Button with a `menu` or `dropdown`, which takes a plain Button from 35 KB to 27 KB gzipped. A click made while it loads still opens the menu.
- Input: `bind:input_element` hands out the field, `autofocus` focuses it on mount (inside a modal too), `onkeydown`/`onkeyup` run after the Input's own key handling, and `onfocus`/`onblur` receive the event.
