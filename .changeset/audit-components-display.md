---
'@delightstack/components': patch
---

PDF keeps page canvases only for the pages within three pages of the ones on screen. A page that scrolls further away gives its canvas back and draws again when it returns, so a long document no longer holds a canvas for every page it has shown (gigabytes over a few hundred pages, which blanked or crashed the tab on iOS Safari). A zoom change frees the far pages' canvases too, instead of leaving them at the old size. In `single_page` mode the same range applies around the current page.

A Table with `onrowclick` is now keyboard operable: body rows take a roving tabindex (one row in the Tab order), ArrowUp and ArrowDown move between rows, Home and End go to the first and last, and Enter or Space does what a click does. A focused row shows a focus ring. Editable tables keep their cell navigation and get no row focus.

Table's role is `table` (with `cell` cells) unless `editable` is on, when it stays `grid` (with `gridcell` cells): only editable tables have arrow-key cell navigation. With virtual scrolling, the table carries `aria-rowcount` and each rendered row its `aria-rowindex`. Tests that find a non-editable table by `role="grid"` need to look for `role="table"`.

Table's CSV export prefixes text cells that start with `=`, `+`, `-`, `@`, a tab or a carriage return with a single quote, so a value such as `=HYPERLINK(...)` opens as text in Excel or Sheets rather than running as a formula. Numbers are unchanged. A value containing a carriage return is now quoted.

Table's last body row has rounded bottom corners matching the frame (its `--table-radius` minus the 1px border, squircle where the browser supports it), so the focus ring on a clickable last row follows the frame's corners instead of being cut off by them. The row looks the same at rest.

Table's CSV export quotes and formula-guards header labels the same way as cells, so a column labeled `Name, first` or `=Total` no longer breaks the header row.
