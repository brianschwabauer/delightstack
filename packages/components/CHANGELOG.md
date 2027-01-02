# @delightstack/components

## 3.4.4

### Patch Changes

- 226230d: Button: a `menu` or `dropdown` stays where it opened while it closes. On the left half of the window it jumped to the button's other edge first, then played its closing animation there.

## 3.4.3

### Patch Changes

- e4897c9: Gallery and Carousel: a click beside the content closes the lightbox, also when the mouse button is held for a moment, and also for `custom` slides, where the space around what the snippet's outermost element wraps is the background.

## 3.4.2

### Patch Changes

- 4351f39: Input: wrapped rows of chips (`multiple`) sit as far apart as the chips in a row do. They were up to twice as far apart. A one-row field keeps its height.

## 3.4.1

### Patch Changes

- c87928a: Pagination: a mouse click on a page, Prev or Next changes the page in Chrome again. The pressed button sat behind its own container, which got the click instead.

## 3.4.0

### Minor Changes

- 2058a23: Dialogs, sheets and menus on a phone:

  - A small `Modal` is a bottom sheet on a phone: as tall as its content, up to two thirds of the screen. It slides up from the bottom edge, a swipe down closes it the way the close button does, and it stays above the on-screen keyboard. One with more in it, or with a `height`, fills the screen as before. An `alert-modal` stays a card.
  - A `Modal` or `Alert` opened over another dialog dims that dialog too, at every width, and a press on it only closes the one on top.
  - On a phone, buttons placed straight in a `Modal` footer fill its width: one takes the line, two share it.
  - `BottomSheet` has `scroll_in_place`: the content scrolls at every snap point instead of moving the sheet to its full height first. A let-go sheet settles on the snap point nearest to where it was heading, a slow pull needs about 60px to count, and a row that scrolls sideways inside the sheet keeps a finger that drifts up or down.
  - A finger or pen outside an open `Popover`, `ContextMenu`, `Select` or `DatePicker` only closes it, and doesn't press what is under it. A mouse works as before.
  - Android's Back closes a `Modal`, `Alert` or `BottomSheet` the user can dismiss, instead of leaving the page.
  - `Button`: an `onclick` promise that resolves to `false` shows no checkmark, and a button that is waiting for the page to load is no longer grayed out. It is still disabled until then, with the disabled cursor and no hover. The arrow of a button with a `dropdown` now waits the same way; a press on it before that was lost.
  - `Toggle`: a long label wraps beside the switch instead of dropping below it.
  - `HelpTip`: near the edge of a phone its tip keeps its own width and shifts to fit, instead of being squeezed.

### Patch Changes

- Updated dependencies [b29b404]
  - @delightstack/utilities@2.3.0

## 3.3.0

### Minor Changes

- a75667b: Menus and lists: the first and last rows are as tall as the rest inside their highlight, which used to come out a few pixels shorter than the rows between them. `--list-row`, `--list-row-dense` and `--list-row-comfortable` set the row height, and loading rows and a menu's corners follow it. A leading icon (the `icon` prop on `ListItem`, and context menu icons) sits 4px nearer the row's edge, level with the space above it.

## 3.2.1

### Patch Changes

- aaaa074: `Tree`: a node that `can_drop` refuses to put something in is outlined in red, not as one that takes it.
- Updated dependencies [bbd1cae]
  - @delightstack/styles@1.6.3

## 3.2.0

### Minor Changes

- 66cf961: Tree: a new drag. The row lifts from its press and the others slide apart to show where it lands. It works by touch, moves a multi-selection together (`ondrop` gets `nodes`), opens a closed branch it rests on, and `draggable="siblings"` keeps a node in its own list. With `drag_copies`, holding Alt drops a copy. `can_drop` refuses places. Alt with the arrow keys moves a node from the keyboard, and `moveNode` does it from your own menu. `hovered` is bindable. `RowDrag`, `RowDragLayer` and `slideRows` are the same drag for a list of your own rows. Rows are no longer native HTML drags, so they can't be dragged out of the page

## 3.1.0

### Minor Changes

- a71516c: `focusTrap` takes `allowOutsideFocus`, and Modal `allow_outside_focus`: which elements outside may hold focus while the trap stays up. A payment script's bank confirmation, drawn over the page in its own iframe, can now be typed into while a Modal is open

### Patch Changes

- Updated dependencies [a71516c]
  - @delightstack/utilities@2.2.0

## 3.0.5

### Patch Changes

- bca6f70: Button: `size` 0 to 3 uses the same font as an Input or Select of that size, so they are one height in a row. A size 0 button is 14px (it was 13px), and a sized button now shrinks with `data-density="compact"`.

## 3.0.4

### Patch Changes

- 9e06ebd: Published straight from the repository's release workflow with npm trusted publishing, without a stored token.
- Updated dependencies [9e06ebd]
  - @delightstack/diff@1.1.4
  - @delightstack/styles@1.6.2
  - @delightstack/utilities@2.0.1

## 3.0.3

### Patch Changes

- 27bdcb2: Select: a dense, clearable field keeps its height when a value is picked

## 3.0.2

### Patch Changes

- 6bfaf98: Input: in a narrow field with a suffix ("lb", "min"), the resting label now stops short of the suffix instead of running under it. Wide fields look the same.

## 3.0.1

### Patch Changes

- 7903c81: A Carousel narrower than the window now fits a wide photo inside its own box instead of cropping it, because its slides measure themselves rather than the window.
- 7903c81: A Carousel no longer shows a thin line of the next or previous slide at its edges when its box sits at a fractional pixel position. At rest only the active slide is drawn; the neighbors still show while you drag, while a slide or fade transition runs, and while the slides spring back after a short drag. Known limit: with `animation="zoom"` (the Gallery slideshow) the neighbors stay drawn, so the line can still show there.
- 7903c81: A Carousel given new items and a new `slide` at the same time now shows that slide instead of jumping to the last item when the new list is shorter than the old position.
- 471eafd: Modal: a button in the header's end sits as far from the panel's side as from its top.

## 3.0.0

### Major Changes

- 1e9b0f2: Input: picking a suggestion now puts the option's `value` in the field, as a native `<datalist>` does. `bind:value`, the Form value, the submitted value and `onchange` all get `value`; `label` is only the text the suggestion list shows. Before, the field, `bind:value` and the Form got the label while `onchange` got the value. If your options pair a code with a name (`{ value: 'nyc', label: 'New York' }`) and you want the name in the field, make the name the `value`. In number mode `onchange` now receives the number, not the option's string.

  Form: reset and the dirty check no longer go through JSON. A Date in `data` comes back as a Date with its original time after a reset (it used to come back as an ISO string, which DatePicker showed as empty), a Date changed to another time makes the form dirty, and Files survive a reset.

  HelpTip: the `?` button is now described (`aria-describedby`) by a hidden copy of the help text, so screen readers announce the explanation on focus. Before, they heard only the label, since the popover is portaled to the end of the page and focus never moves into it.

  Form: a File in the starting `data` no longer makes the form dirty from the start or after every reset. The form keeps its starting values by reference except plain objects, arrays and Dates (which it copies), so the File you passed in is the same File after a reset, and choosing a different File still makes the form dirty. A function in `data` no longer throws.

  HelpTip: the copy of the help text that describes the button carries the `hidden` attribute. Links in a help snippet no longer get a second, invisible tab stop, and screen readers in browse mode no longer read the text twice; the button's description is unchanged.

  Modal, CommandPalette, Popover, BottomSheet and Gallery no longer call `preloadFocusTrap` from `@delightstack/utilities`, which no longer exists now that its focus trap is built in and made as the overlay opens. They threw `preloadFocusTrap is not a function` on mount. Nothing to change in your app.

### Patch Changes

- 1e9b0f2: PDF keeps page canvases only for the pages within three pages of the ones on screen. A page that scrolls further away gives its canvas back and draws again when it returns, so a long document no longer holds a canvas for every page it has shown (gigabytes over a few hundred pages, which blanked or crashed the tab on iOS Safari). A zoom change frees the far pages' canvases too, instead of leaving them at the old size. In `single_page` mode the same range applies around the current page.

  A Table with `onrowclick` is now keyboard operable: body rows take a roving tabindex (one row in the Tab order), ArrowUp and ArrowDown move between rows, Home and End go to the first and last, and Enter or Space does what a click does. A focused row shows a focus ring. Editable tables keep their cell navigation and get no row focus.

  Table's role is `table` (with `cell` cells) unless `editable` is on, when it stays `grid` (with `gridcell` cells): only editable tables have arrow-key cell navigation. With virtual scrolling, the table carries `aria-rowcount` and each rendered row its `aria-rowindex`. Tests that find a non-editable table by `role="grid"` need to look for `role="table"`.

  Table's CSV export prefixes text cells that start with `=`, `+`, `-`, `@`, a tab or a carriage return with a single quote, so a value such as `=HYPERLINK(...)` opens as text in Excel or Sheets rather than running as a formula. Numbers are unchanged. A value containing a carriage return is now quoted.

  Table's last body row has rounded bottom corners matching the frame (its `--table-radius` minus the 1px border, squircle where the browser supports it), so the focus ring on a clickable last row follows the frame's corners instead of being cut off by them. The row looks the same at rest.

  Table's CSV export quotes and formula-guards header labels the same way as cells, so a column labeled `Name, first` or `=Total` no longer breaks the header row.

- 1e9b0f2: Image placeholders are decoded with `thumbHashToDataURL` from `@delightstack/utilities`, so `thumbhash` is no longer a dependency.

  `createMatrix()` from `@delightstack/components/media` now returns `DOMMatrix` instead of `any`.

- Updated dependencies [cadbfa3]
- Updated dependencies [21fcaaf]
- Updated dependencies [e1c7472]
  - @delightstack/diff@1.1.3
  - @delightstack/styles@1.6.1
  - @delightstack/utilities@2.0.0

## 2.10.1

### Patch Changes

- 80c05aa: Carousel and the Gallery slider leave their hidden "Media Item n of m" status empty until they have items, so server-rendered HTML no longer says "Media Item 0 of 0" (Carousel) or "Media Item 1 of 0" (Gallery). The status element itself is still rendered.

## 2.10.0

### Minor Changes

- 8cfa242: Button has a `wrap` prop, which breaks a long label onto more lines where there isn't room for it.

  An `active` Button shows in Windows high contrast (forced colors), in the system's highlight colors.

### Patch Changes

- 91e6bbe: A press in a BottomSheet that starts on something with its own drag no longer drags the sheet: a Range or a native range input, and anything with `touch-action: none` or a `data-no-drag` attribute. A `snap` set while the sheet is moving is where it goes once the move ends; before, it was lost.

  `sortable` with a `handle` drags as soon as a finger moves on the handle, without the hold it needs on an item. A tap on the handle is still a click.

- 8cfa242: CommandPalette finds what was typed instead of commands whose long description happens to contain its letters in order. A description matches only as a whole, a keyword or category as a whole or from the start of a word (`kbd` finds `keyboard`, `dm` finds `dark mode`), and a title by its letters in any place. Titles rank above keywords, and keywords above descriptions; letters scattered over a title rank last.
- 8cfa242: Counter shows its real number until its count starts, so one further down the page never reads 0, and a printed page has the final number even mid-count. While it counts it keeps the width of the final number, so what is beside it stays in place. A `value` that arrives late shows without `skeleton` too.
- 8cfa242: FileUpload's `onselect` gets the files just picked or dropped. It got every file chosen so far, so an app that uploads what it is handed uploaded the first pick again with the second. The whole list is in `bind:files`.
- 869e2ba: Android's Back closes an open Popover, button menu or context menu instead of leaving the page, innermost first, in browsers with `CloseWatcher`. A popover with `close_on_escape_key={false}` leaves Back alone.
- 8cfa242: An error toast stays 10 seconds by default, and until it is answered or dismissed when it has an action. A `duration` on the toast still decides.
- Updated dependencies [91e6bbe]
- Updated dependencies [0475738]
  - @delightstack/utilities@1.7.0

## 2.9.2

### Patch Changes

- 0e20cb4: A page that changes all the time (a canvas being dragged on) no longer pays for `Modal`, `CommandPalette` and `Input` being loaded: their `:has()` rules had the browser search the whole document again after every change. An open `Modal` or `CommandPalette` now locks page scrolling with `lockBodyScroll`, as `BottomSheet` and `Gallery` do.

## 2.9.1

### Patch Changes

- a725100: Carousel: an inline carousel lets the page scroll on the very first touch, not only after it has been touched once

## 2.9.0

### Minor Changes

- f263e96: New components: `Badge`, `Drawer`, `HelpTip` and `Kbd`. `SKILL.md` has recipes for page headers, cards and empty states.

  Fixes:

  - A `toast()` raised inside an `$effect` no longer runs that effect again
  - `Counter` and `Stat` render the real number on the server, and show the decimals a value has (4.8 was shown as 5)
  - A curved `Chart` line stays between its points instead of dipping below zero or passing a peak
  - `Alert` stays a small dialog on phones, and a `Modal`'s footer docks at the bottom there
  - Fields and wells inside `Modal`, `BottomSheet` and `CommandPalette` can be told apart from the panel in dark mode
  - A selectable `ButtonGroup` is as tall as the controls beside it
  - A Button's menu lines up with the button instead of hanging off its far side
  - `Table` fades its rows at an edge it scrolls past, inside a frame that stays sharp, and no longer clips the start of a "j"
  - `Breadcrumbs` takes two crumbs with the same address
  - `List`'s `padding_y` works, and nested `comfortable` rows indent on the correct side
  - `Callout` has no accent bar
  - A checked `Checkbox`, `Radio` and `Toggle`, and a `Range`'s fill, have a darker edge when the brand color is too pale to see on a light page
  - The sort icon in a right-aligned `Table` header sits before the label, so the label lines up with its numbers
  - A selected `ListItem` has no divider along its edges

  Additions:

  - `ListItem`: `value`, `icon`, `start`, `description`, `end`
  - `Tabs`: items take an `id`, and `tab` then holds it
  - `Input`, `Select`, `DatePicker`: `width`
  - `Popover`: `padding`
  - `BottomSheet`: `title`

  Breaking:

  - `ButtonGroup`, `List`, `ListItem` and `ThemeToggle` `onchange` receive an object, like every other component: `{ value }`, `{ value }`, `{ checked }`, `{ theme }`
  - `List`'s `value` holds the selected items' `value`s where they have one
  - Table column `minWidth` is `min_width`; Tree `allowChildren` and `parentId` are `allow_children` and `parent_id`; Calendar event `allDay` is `all_day`; Video `ontimeupdate` receives `{ current_time, duration }`
  - `popover_placement` on `Button` follows the button's side of the window by default. Pass `'bottom-end'` for the old placement

### Patch Changes

- Updated dependencies [07fa6a1]
- Updated dependencies [b483666]
  - @delightstack/styles@1.6.0
  - @delightstack/utilities@1.6.0

## 2.8.0

### Minor Changes

- e5f1072: Panorama takes `wheel_zoom`. Off, the mouse wheel scrolls the page past the panorama, and a trackpad pinch or Ctrl + wheel still zooms. Fullscreen the wheel always zooms.

  An inline Carousel's panorama slide can be dragged to look around. A sideways drag turns the view instead of changing slides, a vertical swipe still scrolls the page, and the wheel scrolls the page.

  A panorama swiped quickly into view in a Carousel keeps drawing. It used to stop drawing for good, so dragging it seemed to do nothing.

## 2.7.0

### Minor Changes

- a3b6364: Fixes found while porting the components to Solid:

  - `onFocusWithin` reports focus moving in and out again (its delayed check ran without the element), and a check still pending at cleanup no longer runs.
  - `tooltip` stays on screen with the new text when its message changes while it shows, and a pending show finishes with the new text.
  - `onDragDropFile` keeps every file of a drop that mixes files and folders. The items were read after an await, when the browser had already emptied them.
  - `truncateText` shows text within the limit whole (the middle mode repeated it), cuts an odd limit to exactly that many characters, and starts from the full text when it runs again with new options.
  - Form: `data` and the submit are reactive when the app passes a plain object or no data at all. The form sets `novalidate` and reports native constraints (`required`, `type="email"`) as its own errors instead of the browser's popup.
  - ButtonGroup takes an `aria-label` for its group.
  - Popover: `close_on_escape_key={false}` keeps it open on Escape. Listeners and the tabindex it added are removed from the trigger they were added to, and a popover closed (or a focus that left) before its opening tick no longer shows.
  - ThemeToggle with `disable_auto` starts on light or dark instead of auto.
  - Alert calls `oncancel` once per cancel. Cancel, the backdrop and Escape each fired it more than once, and an app closing the alert no longer counts as a cancel.
  - Modal morphs out of `transition_target` on every open, not only the first.
  - CommandPalette returns focus to its opener when it closes before focus-trap has loaded.
  - ContextMenu closes on Escape when focus is outside the menu (after a right-click).
  - Select: arrow keys skip disabled options, picking an option keeps focus on the trigger, and the field is marked touched only after the pick is committed.
  - Radio, Range, Input, Checkbox, Toggle, Rating and Select read their Form value during the first render, so the server HTML already shows it. A checked radio, a slider, a filled field's label, a checkmark and a switch no longer animate into place on load.
  - Range: a vertical slider takes the room it draws in instead of overflowing.
  - Toggle with `label_position="start"` puts the label before the switch.
  - Input: a mask shows each typed key once, keeps the caret after a key typed mid-value, and Backspace over a literal removes the digit before it. The chip field asks the keyboard for an Enter key (Android showed "Next", which moved focus without a keydown) and reads a comma from the inserted text, so Android keyboards, pastes and IME input end a chip too.
  - Fieldset: a grid's columns shrink with the fieldset (`minmax(0, 1fr)`). A collapsible legend presses and ripples, and "Show more" hands focus to the legend instead of dropping it.
  - Steps dims a chevron pager that has nothing more to scroll. The rule never matched Button's inner button.
  - Pagination: the page buttons are keyed, so focus stays on the clicked page. At phone width the page size and info wrap onto their own lines and Prev and Next shrink to their arrows.
  - Button keeps an app's `style` font-size when it has no `size`. The size directive stripped it, which dropped Pagination's page-size font.
  - Breadcrumbs: the current crumb ellipsizes instead of the trail overflowing.
  - BottomSheet: a press holds the sheet still mid-move instead of fighting the drag, and a sheet pressed while closing finishes closing.
  - Ripples and pressed states for Rating stars, chip remove buttons (Input, Select), Select's clear button, FileUpload's remove button, Code's copy button, Toast's close button, interactive Avatars, AvatarGroup's "+N" and avatar links, DiffViewer's "Show unchanged lines" bar, and the Toggle track (which also gets a hover tint).
  - Table: rows whose group value is blank join "Other" instead of heading a group with an empty label. The export button and menu, group headers, the row expander and boolean cells get hover, press and ripple.
  - TableCellEditor commits a second edit when it stays open after the first (Enter on the last row), and its boolean toggle gets hover, press and ripple.
  - QR: the `downloadable` prop is gone. It rendered nothing since the built-in button was removed; call `triggerDownload()` instead.
  - Carousel keeps a custom item that has no `src`, `goToSlide` resolves the index the same way the rest of the carousel does, and the slide zoom starts once instead of twice.
  - Corkboard notes get a hover tint, a press and a ripple.
  - Chart: the intro animation plays to the end before its class comes off. With tooltips off the marks are no longer empty tab stops. The legend toggles press, ripple and ease their hover tint out.
  - Tree: the drop marker clears when a drag leaves a row, and Enter or Space from a clicked chevron or checkbox acts on the cursor's row. Rows and the Retry button ripple, Retry gets hover and press, and the chevron's hover tint eases out.
  - SplitPane: arrow keys step past snap points and Home/End reach the minimum and maximum. The expand buttons press and ripple.
  - Accordion: arrow keys skip the headers of an accordion nested inside an item.
  - Panorama: the loading overlay no longer picks up the global `.loading` spinner, the last view change of a drag is reported, and Home during a zoom or a fling lands on the start view. Hotspot markers press and ripple.
  - PDF: scrolling no longer jumps back a page. The toolbar buttons press and ripple.
  - List renders its `id`. ListItem: the menu button is named "More options", link rows close their menu, and a disabled link row doesn't navigate.
  - Video: a source that fails to load (a 404) shows the error overlay, and the chosen speed survives a quality switch. On a short player, taps on the control scrim reach the big play button, an open menu is no longer cut off by the player, and the settings menu is never wider than the player.
  - Gallery: a click on a tile's action button no longer reaches `onclick`, `favorite` stays on its item when an earlier item is dropped, a slider starts on the `slide` it was given, and the play button's label changes to "Pause Slideshow" while it plays.
  - Typewriter: under reduced motion, an `oncomplete` handler that reads state no longer reruns the component's effect until Svelte stops it.
  - Confetti: changing a prop while a cannon or rain runs no longer stops it.
  - Confetti: under reduced motion `onend` still fires. Nothing plays, so it ends at once.
  - Input: an autocomplete field asks the keyboard for an Enter key and ignores Enter while an IME composes. The chip field turns autocapitalize and autocorrect off, spellcheck off unless set, and carries `aria-invalid`, `aria-required`, `aria-describedby` and `aria-busy`. A digits-only mask brings up the numeric keyboard. Removing a focused file keeps focus in the file list. A native form reset puts the starting value back in the field.
  - Select: Space opens the list and picks the highlighted option (a space in a type-ahead stays part of it). Focus leaving closes the list and marks the field touched, also when it passes through without opening. The search field takes focus within the tap, so a phone opens its keyboard, asks for an Enter key and ignores Enter while an IME composes. The trigger carries `aria-required`, and a native form reset goes back to the starting value.
  - Form: a second submit while an async schema validates no longer validates and submits twice.
  - CommandPalette: its shortcut works when another palette with a different shortcut, or none, mounts after it. The input asks for a "Go" key and ignores Enter while an IME composes.
  - Checkbox, Toggle, Radio, RadioGroup, Range, Rating and FileUpload go back to their starting value on a native form reset.
  - Range: a touch drag from the track works (it was cancelled by the page scroll), a swipe that scrolls the page past a slider leaves it alone, a vertical slider drags by touch, a drag commits once, two thumbs on one value can both move off it, and a track press focuses the thumb it moved without a focus ring.
  - Rating: a tap no longer leaves the hover preview showing, and a click focuses the slider instead of a hidden star button.
  - FileUpload: a plain form posts the picked files. The input was emptied after each pick.
  - Toast: a tap no longer expands the stack and pauses the countdowns, and a loading toast no longer picks up the global `.loading` styles.
  - Popover: a click into a field outside an open click popover keeps the focus there (the focus trap pulled it back during the close animation), and reopening it mid-close focuses the first item. A trigger inside a fixed element added after the portals opens its panel beside it, not at the bottom of the page. A left or right popover too wide for a phone shifts to stay on screen.
  - Tabs: a row too long for its container scrolls sideways, with no scrollbar and eased fades at the edges, instead of widening the page, and brings the active tab into view.
  - Steps: a click, Enter or Space on a step keeps focus on that step instead of dropping it to the page.
  - Breadcrumbs: in a narrow container the crumb before the current page truncates first, then folds into the menu, and the current page gives way last.
  - Pagination: with no items the info reads "Showing 0–0 of 0".
  - `truncateText` treats text the app changes later as the new full text. Svelte wrote it to the text node the cut had replaced, so it never showed.
  - Hover styles apply only on devices that hover (`@media (hover: hover)`), so a tap no longer leaves a hover tint behind: Button, CommandPalette, ThemeToggle, Toast, Checkbox, Radio, Fieldset, FileUpload, Input, Select, Range, Tabs, Steps and Pagination.
  - TableCellEditor: the phone keyboard shows a Done key, and a cell with its own suggestions turns off the browser's autofill. A select whose menu opened by typing keeps the typed option highlighted, and a custom editor gets focus when it opens.
  - Table: a shift-click after a sort selects from the row clicked before, wherever the sort moved it. Shrinking the data under a deep virtual scroll shows the rows that are left (it showed none), and a window-scrolled virtual table no longer grows past its rows. The export menu closes on Escape, with focus back on its button, and on a press outside it. The checkbox, grip and expander columns keep their width at phone size (the checkbox column shrank to 12px).
  - Tree: a lazy node whose load brings no children becomes a leaf. A chevron or checkbox click hands focus to the tree instead of leaving it on a hidden button, and after the app closes the branch holding the cursor, the arrow keys go on from the nearest open row instead of the first.
  - ListItem: wrapped text lines up at the start, and link rows show the focus ring.
  - Carousel: shrinking the items past the shown slide shows the last one. Moving on from a PDF slide no longer throws (the slide's own transform was read as a page). Space plays or pauses a video slide that has already loaded, and embeds no longer get `allowfullscreen`.
  - Gallery: the lightbox is a modal dialog (`role="dialog"`, `aria-modal`), and the inline slider a labelled region. A tile's hover shadow and tint snap in and fade out.
  - Image: the fallback icon carries the image's alt text as its label.
  - PDF: a `page` above 1 at load is the page shown. Zooming keeps the reading place, and pages that were still drawing when the zoom changed are drawn again at the new size. The page box asks for a number pad with a Go key, the search box for a Search key, and Enter while an IME composes no longer searches.
  - Video: focus stays in the player after the big Play button goes. The speed and quality menus close on Escape and on Tab, move with the arrow keys, Home and End, and hand focus back to their button after a pick. The big Play button no longer covers an error. A new `src` loads and clears the old error. A tap while the controls are hidden only shows them.
  - AvatarGroup: revealing the hidden avatars from the keyboard keeps focus in the group.
  - Calendar: one tab stop for the days. Time slots wrap below the grid when the calendar is too narrow for both.
  - Chart: the tooltip stays inside the plot. Hiding a series with an index past the data no longer counts toward the visible series.
  - Code: copy does nothing (and doesn't throw) where the Clipboard API is missing.
  - Comparison: a vertical swipe scrolls the page instead of moving the divider. Touch drags it only sideways, a tap places it, and the handle takes a drag in any direction. ArrowUp moves a horizontal divider the same way as ArrowRight, and a vertical comparison sets `aria-orientation`.
  - DiffViewer: a long token (a URL) wraps instead of widening the table.
  - Expand: open content no longer clips the focus rings and shadows at its edges.
  - SplitPane: a collapsed pane is inert, so Tab no longer reaches its links.
  - Timeline: a loose date string ("Jan 10") shows as given instead of with a year the browser made up, and a date-only ISO string shows its own day instead of the day before west of Greenwich. Focus moves to the other scroll button when the focused one goes away.
  - Typewriter types and deletes whole characters, so an emoji, a flag or an accented letter never shows half-typed. Under reduced motion `onstart` fires before `oncomplete`.
  - Hover styles apply only on devices that hover in Table, TableCellEditor, Tree, ListItem, Avatar, AvatarGroup, Calendar, Chart, Code, Comparison, DiffViewer, SplitPane, Timeline, Accordion, Corkboard, Panorama, PDF and Video.
  - Table: an auto-fit (double-click, Enter or Home on a resize handle) reports the width it lands on through `oncolumnresize`. The resize handles carry the column's width (`aria-valuenow`) and minimum (`aria-valuemin`). The export menu moves with ArrowUp, ArrowDown, Home and End, wrapping, and the arrows on its button enter it. The grid is `aria-busy` while it shows its skeleton.
  - TableCellEditor: a number cell asks for the text keyboard, since iOS's decimal pad has no minus key. Picking an option with the pointer saves it and keeps focus in the cell with the menu closed, instead of closing the edit and dropping focus on the page.
  - Tree: collapsing a lazy node while its children load keeps it closed when they arrive and stops the spinner. A second ArrowRight while it loads no longer cancels the open. A tap no longer leaves a row's hover look behind.
  - Select: a tap no longer leaves the highlight on the tapped option. The first arrow key in a panel that just opened steps from the selected option, and an arrow that opens the panel starts on the selected option.
  - Modal: focus moves into the dialog as it opens, onto an element marked `autofocus` or else the dialog itself (no focus ring, no phone keyboard). It stayed on the button behind it.
  - Focus goes somewhere sensible when an overlay, Callout or Toast closes: back to the opener while it can take focus, else where the menu or popover that held the opener sends it, else the nearest control after the opener's place, then before it. A Callout with no opener uses its own place and a Toast the next toast. It fell to `<body>`. The rule is `noteFocusReturn` in `@delightstack/utilities`, and `focusTrap` uses it.
  - `focusTrap` returns focus without a focus ring when a pointer closed the trap (closing the Gallery lightbox by a click, say). Chrome showed one whenever a key had been pressed earlier.
  - Pagination's page-size menu opens on the current size, so the arrow keys go on from there. A ListItem with `active` marks its control `aria-current="true"` (rows with `item_selected` keep `aria-selected` instead), and a click-opened Popover opens on the control marked current.

- 904cde4: DatePicker: a field that opens a Calendar to pick a date, or a start and end date with `range`. It takes `min`, `max`, `disabled_dates`, `locale` and `week_starts_on`, submits `YYYY-MM-DD` in hidden inputs under `name`, and inside a Form shows the form's value and errors, with `required` blocking an empty submit.
- 2534315: Form: works with SvelteKit form actions. With `action` (or `method="post"` for a page's default action), a submit that passes validation goes to the action, as a native post or through `use:enhance` attached with `{@attach fromAction(enhance)}`, and keeps the button that was pressed. An invalid submit never reaches `enhance`. `errors` shows the field errors an action returns with `fail()`. Other attributes and attachments now pass through to the `<form>`.
- ac2d9b8: - ButtonGroup: `stretch` fills the parent's width, with the buttons sharing it equally (segmented controls too).
  - Modal: on a phone it fills the screen, with no strip of page under it. `width`, `height`, `max_width` and `max_height` shape only the desktop panel, so a sized modal no longer needs `!important` to fill a phone. `backdrop_color` (or the `--modal-backdrop` token) colors the veil behind it.
- 22e5232: Fixes from the review:

  - PDF: Download works when the file was passed as bytes (pdf.js took ownership of the buffer).
  - Table: a row with nested data selects when `selected` is bound to `$state`. Rows match by `row_key` when one is set, then by structure.
  - BottomSheet and Gallery: swapping one overlay for another no longer leaves the page scrollable under the new one, or locked once both close. They share a counted lock (`lockBodyScroll` from utilities).
  - Form: reset (the reset button or `reset_on_submit`) puts back controls bound to the app's own state (`bind:value`, `bind:checked`), not only the fields bound to `data`.
  - Select: options render only while the dropdown is open (and through its close animation), so a closed Select with thousands of options no longer keeps thousands of elements in the page.
  - Button: Popover loads only for a Button with a `menu` or `dropdown`, which takes a plain Button from 35 KB to 27 KB gzipped. A click made while it loads still opens the menu.
  - Input: `bind:input_element` hands out the field, `autofocus` focuses it on mount (inside a modal too), `onkeydown`/`onkeyup` run after the Input's own key handling, and `onfocus`/`onblur` receive the event.

### Patch Changes

- 2d3fc7d: Depend on other delightstack packages by caret range instead of an exact version, so an app gets one copy of each (one `DelightError` class, so `instanceof` checks work across packages).
- Updated dependencies [a3b6364]
- Updated dependencies [09a846e]
- Updated dependencies [22e5232]
  - @delightstack/utilities@1.5.0
  - @delightstack/styles@1.5.0

## 2.6.2

### Patch Changes

- c6c3f36: Select search keeps an option when every word of the query appears in its label, in any order, with case and accents ignored: "mabel aldridge" finds "Mabel Anne Aldridge" and "jose nunez" finds "José Núñez". Ranking is unchanged: labels that start with the query, then labels where every word starts a word, then the rest.
- 05cb52a: Toaster's bottom positions honor a `--toast-offset-bottom` CSS variable (default `0px`), so an app with its own fixed bottom bar, such as a phone tab bar, can lift the toasts above it.

## 2.6.1

### Patch Changes

- a0ad044: Tree: a click makes its row the active one (`aria-activedescendant`, the bindable `focused`). Focusing the tree by pointer made the first row active and a click never moved it, so keys that act on the active row (an app's Delete, the arrow keys) started from the first row instead of the clicked one.

## 2.6.0

### Minor Changes

- 207e181: `Button` keeps a caller's `aria-pressed` outside a selectable `ButtonGroup`, so a toggle button is announced as one. New per-component export paths `./actions/Button.svelte`, `./display/Tree.svelte`, `./display/SplitPane.svelte` and `./feedback/Toast.svelte`, so an app can import one component without pulling its whole barrel into the same chunk.

## 2.5.2

### Patch Changes

- 7048df2: Popover: the arrow is one SVG shape stroked once along its outer edge, and its fill overdraws the panel border under its mouth, so no seam or hairline crosses it at any device pixel ratio. A popover that is a `List` takes its squircle corner from its rows (outside = inside + gap), so the corner row's highlight runs parallel to the panel.

  Modal: the panel and backdrop take `margin: 0`, so a modal declared inside flowed content (a prose `> * + *` margin) no longer opens a strip of page above the backdrop.

## 2.5.1

### Patch Changes

- 6bfd061: Popover, Modal, CommandPalette, BottomSheet and Gallery load the focus-trap code while the page is idle after they mount instead of at startup, so the first open still traps focus straight away.
- Updated dependencies [6bfd061]
  - @delightstack/utilities@1.4.1

## 2.5.0

### Minor Changes

- 0ea3809: - Select: a search ranks what it keeps. Labels that start with the query come first, then labels where a later word does, then labels that only contain it ("Kan" lists Kansas before Arkansas). The top match is highlighted as you type, and Enter picks it even when nothing is highlighted (e.g. `onsearch` results that arrived after the last keystroke).
  - Input: the autocomplete panel opens only when it has something to show (suggestions, the spinner, or the load error). An `onfilter` or `options` list that comes back empty no longer opens a "No results" panel, and `aria-expanded` follows what is on screen. Enter goes on to the form, and to any keydown listener around the field, whenever no suggestion is highlighted (before, an open panel swallowed it).
  - Input: new `strength` prop, an outside verdict for the password meter that replaces its own score: `strength={{ level: 1, label: 'Found in a data breach' }}` fills one red segment and shows that label, so the meter can't say "Fair" next to a rejection.
  - List: Up/Down move focus between the rows' buttons, links and checkbox/toggle inputs, Home/End jump to the ends, and disabled rows are skipped. A List inside a Button `menu` now works as a menu from the keyboard. Only when a row's own control has focus; Tab order, text lists and radio rows (which the browser already handles) are unchanged.
  - Button: buttons inside an Alert paint again. Every Button set `perspective` for the depth of its press, and Chrome then skipped painting buttons in the Alert's animated panel (Delete and Cancel were in the DOM and clickable but blank). The press is now the same depth drawn as a flat `scale`, and Button sets no `perspective`.
  - Button: the tooltip is hidden while something the button opened is showing: its own `menu` or `dropdown`, or a separate popover the button marks with `aria-expanded`. It no longer sits over the menu. A consumer's `aria-expanded` and `aria-haspopup` now reach the button (Button's own values used to replace them even without a `menu`). A Button with `href` stays a plain link with no `role`, with or without a `menu`.
  - Button: new `dropdown_label` prop names the split button's chevron (default "Toggle dropdown").
  - Button: disabled outline, transparent and translucent buttons take their label from their own colour (accent, error, success, warning or the action colour) drained to low chroma, at a lightness that keeps 3:1 against the page in both schemes. The disabled overlay button is dimmer.
  - Avatar: initials are built from grapheme clusters, and only from words that start with a letter or number, so "Fred 🎉" shows "F" instead of "F�". A name with no such word shows its first grapheme ("🎉").

### Patch Changes

- Updated dependencies [0ea3809]
  - @delightstack/styles@1.4.1

## 2.4.0

### Minor Changes

- c8f1fc9: actions, feedback, navigation: one Escape press now closes one layer. Modal, Alert, BottomSheet and CommandPalette handle Escape on keydown, only when they are the top overlay and the key wasn't already handled, and consume it; Toast's Escape-to-dismiss waits until no overlay is open. Popover closes on Escape keydown and consumes it only while open, so a Popover inside a Modal no longer closes the Modal with it.

  New options: `ButtonGroup` `selectable` (a segmented control with nothing picked yet; an `onchange` handler does the same), `CommandPalette` `shortcut` (default `'mod+k'`, `false` turns it off), `Tabs` `keep_mounted` (visited panels stay mounted, hidden and inert), `BottomSheet` `aria_label` and `initial_focus` (as on Modal; by default an element inside the sheet that already has focus or carries `autofocus` keeps it, otherwise the panel takes it), `Callout` `live` (default `true`; `false` drops the live-region role), and the `disable_for_reduced_motion` confetti option. `@delightstack/styles` adds `--focus-ring-color`, which every focus ring in these components uses.

  Accessibility: Modal is labelled by its title, its close button is named, and `modal_id` is now the dialog's `id`; Alert is an `alertdialog` labelled by its title and described by its message. BottomSheet is named, keeps focus inside while blocking and returns it on close. A Button whose promise `onclick` is running, and Pagination's Prev/Next at the first or last page, stay focusable (`aria-disabled`) instead of dropping focus to the page; the busy Button keeps its focus ring. A disabled link Button loses its `href`, a disabled split Button disables its dropdown trigger, and an icon Button is named by its tooltip. Popover's click trigger gets `aria-expanded`/`aria-controls`, and `open_on_focus` no longer strips an author's own `tabindex`. Breadcrumb separators are no longer list items. Back toasts' controls leave the tab order, and keyboard focus inside the toasts pauses their countdown (focus left by a mouse click doesn't, so the toast still times out). With `keep_mounted`, a tab's `aria-controls` names its panel only while that panel is rendered. Tabs, a segmented ButtonGroup, Pagination and Progress keep their state visible in forced-colors mode.

  Fixes: Callout renders visible in server HTML (no shift on hydration, shown without JavaScript) and animates in only when it is mounted on the client rather than hydrated, decided per callout, so the first callout to appear after load animates too. CommandPalette's arrow keys follow the grouped order on screen, and the page doesn't scroll behind it. ThemeToggle reads the stored theme before the first paint (no sun-to-moon animation on load) and keeps every toggle on the page and in other tabs in step. Confetti honours `disable_for_reduced_motion={false}`, runs at the same speed on 120 Hz displays and clears its `onend` timer on unmount. BottomSheet releases its drag listeners and text-selection lock if destroyed mid-drag. Button sizes `'0000'` and `'000'` get a real font size. The reduced-motion spinner keeps turning. Steps' edge fade is eased, its pager shadow is light-mode only, and the current step no longer pulses. The boxed Tabs thumb's corners are concentric with the track.

- 589eb47: Display and media fixes.

  - Table: the client-side sort orders dates by time, booleans false first, numbers numerically and text naturally (case-insensitive), with empty values last; columns can pass their own `sort` comparator. Clearing a sort now calls `onsort` with `{ column: undefined, direction: undefined }` (the payload type widens accordingly). Row reordering pauses while a sort is active. Ctrl/Cmd+Z inside a cell editor undoes the typing instead of a committed edit. Shadows are light-mode only, with a hairline outline on the drag overlay in dark mode.
  - TableCellEditor: custom editors commit `setValue`'s value with its own type and `ctx.value` is the live draft; autocomplete keeps only the newest response, shows an error row when it fails, and exposes options with `role="option"` and `aria-activedescendant`.
  - ListItem: `onchange` reports the new state (it reported the old one). New `item_role`, `item_id` and `item_selected` props put a role, id and `aria-selected` on the row's own control; List gets a `role` prop.
  - Chart: `height` sizes the plot area and the legend shows below it; tooltips work with touch and from the keyboard (arrow keys over points, bars and slices); crowded x labels thin out; legend buttons carry `aria-pressed`; new `format_value` prop.
  - Tree: lazily loaded children are reachable by keyboard, selection, type-ahead and filter; a double click loads once; a failed load collapses the node and shows a Retry row; `*` loads lazy siblings.
  - Calendar: Page Up/Down clamp to the target month's last day; disabled days are focusable but not selectable; the grid has proper header and week rows.
  - Timeline: items are visible in server HTML and without JavaScript, and items already on the page when it hydrates never fade out; only items mounted on the client (an `onloadmore` batch, a client-side page, including the first timeline to appear after load) scroll-reveal; a failing `onloadmore` stops and shows a Retry button, announced from inside its list item so the row stays a list item; the active node is a still ring.
  - Accordion items without a `value` no longer all open together. Avatar and Stat names include their status, badge and change text; Typewriter reads its text once. SplitPane's `aria-orientation` is corrected, its expand buttons can be reached, and the divider's grab area is 24px. QR shows an error instead of a truncated code when the data is too long. The code tokenizer colours `if (`, `for (` and friends as keywords. Avatar's online status and Panorama's hotspots no longer pulse forever.
  - Video: new `crossorigin` prop (default unchanged); turning captions on shows one track; fullscreen falls back to the native player on iPhone. PDF: new `worker_src` prop; superseded and unmounted documents are destroyed. Panorama no longer leaks a WebGL context when unmounted mid-load and only redraws when something changes. Image recovers when `src` changes after an error. Gallery and Carousel only touch body scroll and selection locks they own; Gallery tiles open on Space and return focus to their own tile. The lightbox leaves arrow keys and Space to focused controls. Carousel animations respect reduced motion.
  - Eased scrims on Gallery, Video and Tree; focus rings use `--focus-ring-color`.

- da2158d: form: RadioGroup, Range and Rating inside a `Form` now take the form's value only when no `value` is passed, like Input, Select, Checkbox and Toggle; a `bind:value` or explicit `value` is no longer overwritten by the form data, and a user change still writes into the form data either way. Their `value` props now default to `undefined` (Range and Rating still display 0). Rating has a `label` prop (shown above the stars and used as its accessible name) and announces "3 of 5". A `Fieldset` with `disabled` now disables every form control inside it, and Checkbox, Toggle and Select now follow a disabled or submitting `Form`. While a `Form` submits, Input fields are `readonly` with `aria-disabled` rather than `disabled`, so the field you pressed Enter in keeps focus. `Form` calls `onerror` when a data-mode `onsubmit` rejects (it was an unhandled rejection).

  Fixes: Input autocomplete renders option labels as text (labels containing markup were injected as HTML); only the latest `onfilter` response is applied, and a rejected one shows an error row instead of an unhandled rejection. Select with `onsearch` shows the options it is given without filtering them again. Range snaps to steps counted from `min` without floating-point artefacts and no longer drops the last tick; `format_value` drives `aria-valuetext`. FileUpload revokes preview URLs on unmount and when `files` is reset, shows why a picked file was turned away (only when no `onerror` handler is passed, so an app that reports it itself doesn't show it twice), and moves focus to a neighbour when a file is removed. While dragging, Range's filled track shows a flat halo instead of a blurred glow, and the FileUpload dropzone gets squircle corners like its sibling surfaces.

  Accessibility: Toggle is a single focusable, labelled control (the native checkbox, with `role="switch"`). RadioGroup is one Tab stop with a roving tabindex and focuses the checked radio on a Form error. Input autocomplete options are the rows' own buttons with `role="option"`, `aria-selected` and the id the field's `aria-activedescendant` names, with no list roles between them and the listbox. Select is named by its label, sets `aria-activedescendant`, has real buttons for chip remove and clear, and Backspace in an empty search removes the last chip. Select and Input autocomplete consume Escape only when their panel is open. The password toggle and chip remove buttons are keyboard reachable. Error text is tied to Checkbox, RadioGroup, Toggle, Range, Rating and Select with `aria-invalid` and `aria-describedby`. Toggle, Range, Checkbox, Radio and Rating keep their state visible in forced-colors mode, and every focus ring in the form controls uses `--focus-ring-color` (falling back to `--color-action`).

### Patch Changes

- 6e97deb: utilities: `createDevRpcHandler(request, bindings, env)` now takes the worker env as a third argument and answers 404 unless `env.DEV` is `true` or `'true'`; pass `env` and set `DEV=true` in `.dev.vars` to keep the local RPC bridge working. `DelightError` no longer imports zod: it recognises Zod errors by shape, and `parseSchema` accepts any schema with a `parse` method (zod is no longer a dependency). `generateID` and `generateTimestampID` use `crypto.getRandomValues` with unbiased selection (falling back to `Math.random` only where the platform refuses it, such as a Cloudflare Worker's module scope), and timestamp IDs never sort before an earlier ID from the same process. The `tooltip` attachment now shows on keyboard focus (`:focus-visible`, including focus inside a wrapper host), hides on blur and Escape, describes its host with `aria-describedby` only while showing (on the single control inside a role-less wrapper), and names only an unnamed button or link with `aria-label`, so a labelled input keeps its label. `mutationObserver` observes children, attributes and text by default (it threw before), accepts `options`, and debounces for real. Also fixed: `hexToRgb` for `#rgb`/`#rgba`/`#rrggbbaa`, the OKLCH to RGB round trip, `parseUrl` keeping an explicit `http://`, `encodeWebsafeBase64` with non-Latin-1 text (now UTF-8; `decodeWebsafeBase64` falls back to one character per byte for data that isn't valid UTF-8, so binary and older Latin-1 values still decode), `ripple` on the Space key, `fitText` re-arming its observers, `truncateText` working on text instead of HTML, `onDragDropFile` calling `onDrag(true)` when the target changes, reading folders past 100 entries, and drawing its indicator with existing tokens.

  styles: `global.css` no longer references the undefined `--link` variable.

  components, presence: `.svelte` subpath exports now carry a `types` condition; components no longer lists a nonexistent `src/lib` in `files`.

  images: drop the unused `zod` dependency.

- Updated dependencies [c169672]
- Updated dependencies [c8f1fc9]
- Updated dependencies [6e97deb]
  - @delightstack/diff@1.1.2
  - @delightstack/styles@1.4.0
  - @delightstack/utilities@1.4.0

## 2.3.3

### Patch Changes

- 760e513: Modal opens without rastering squircle masks on every frame: the full-viewport `.modal` box no longer clips (the panel never reaches its edges), and the scrolling body clips to a round radius at the doubled squircle size, which sits inside the squircle panel. Chrome built a full-size mask layer for every squircle clip and repainted it through the open animation. The panel surface and close button keep their squircle corners, and the mobile layout is unchanged.
- b57f3f6: Popover: an arrowless (`arrow={false}`) or `transparent` popover now shifts along its edge to stay inside the window, like one with an arrow. Before, a popover anchored near the right or bottom of the window hung off screen.

## 2.3.2

### Patch Changes

- 518ee5a: Input: a `multiple` (chips) field is now exactly the control height in every density (dense was 48.8px instead of 40px), with its first row centered, so the resting label, leading icon and typed text share one center line. Wrapped chips still clear the floated label.

## 2.3.1

### Patch Changes

- ed8d027: ListItem: a deselected row no longer flashes `--color-text` (white in dark mode) as its highlight fades out; the highlight keeps the selected colour and stays under the label.

## 2.3.0

### Minor Changes

- 0334877: ContextMenu rows line up like a native menu, with labels in one left-aligned column (rows without an icon keep an empty icon column when another row has one), group hairlines on the row inset, and shortcuts drawn as quiet keycaps that print each key the way the platform writes it (⇧, ⌘ on Apple and Ctrl elsewhere, ↵, ⌫, arrows), including a new `Mod` key name for the platform's main modifier; CommandPalette's shortcut keys use the same caps and glyphs.

## 2.2.2

### Patch Changes

- fcf4e4a: Alert moves focus to its Cancel button when it opens, so keyboard focus is never left on the trigger behind the dialog; focus still returns to the trigger when it closes. Modal gains an `initial_focus` prop (an element, a selector, or a function returning one) for where focus goes on open; the default is unchanged.
- 9a0d3a6: DiffViewer polish: line numbers and text align on the baseline, so a number no longer floats above the line it labels. Changed words are small tinted chips: an insertion is a plain tint with no underline, a deletion keeps its strike in muted text, and a hairline gap keeps an adjacent deletion and insertion from reading as one word. The bar that expands hidden lines shows an unfold glyph.
- 9c89d53: focusTrap activates even when its container has no tabbable node yet: the trap falls back to the container itself, so the Gallery lightbox (and Modal, Popover, CommandPalette) now trap focus, close on Escape and return focus to the trigger. Activation failures are reported instead of swallowed. Gallery lightbox takes initial focus.

  renderHTML gives headings an `id` from their text (`heading_ids` option, default on) and exports `slugifyHeading()` so consumers can build matching anchors.

- Updated dependencies [9c89d53]
  - @delightstack/utilities@1.3.3

## 2.2.1

### Patch Changes

- 3ed8aef: QR codes scan again. The light separator around each finder pattern was not reserved, so data bits were written into it and no reader could locate the code; the second copy of the format bits also overwrote the dark module and skipped one of its own cells.

  `rounded` QR codes scan too: the finder and alignment patterns are now drawn as solid rounded shapes instead of separate dots, in the SVG and in the PNG download.

## 2.2.0

### Minor Changes

- 8fcb443: ContextMenu actions take `shortcut`, `group` and `danger`. `shortcut` (e.g. `['⌘', 'D']`) shows the keys as quiet text on the item's trailing edge. `group` keeps related actions together, and a hairline is drawn wherever the group changes, so an action left out conditionally never leaves a stray divider. `danger` puts a destructive action like Delete in the error color. A menu can also ask for `dense` rows.

### Patch Changes

- Updated dependencies [0964acc]
  - @delightstack/utilities@1.3.2

## 2.1.4

### Patch Changes

- b4a1847: The package now declares `"sideEffects": ["**/*.css"]`, so bundlers can drop the components an app doesn't use. Without it, importing anything from `@delightstack/components` kept every module the barrel re-exports. In one SvelteKit app, every page, sign-in included, loaded a 353 KB chunk (105 KB gzip) holding about 45 components, plus their 302 KB of CSS. Components that app never renders (QR, Timeline, Confetti, Pagination and others) shipped anyway. Nothing to change in your code; components you use are bundled as before.
- 1a72237: `Table` loads its cell editor only when the table is `editable`. The editor is about a third of the component's code (21 KB of the 55 KB the two ship together), and a read-only table used to download it anyway. An editable table imports it as soon as it mounts, and until it arrives an active cell shows its value. In practice it has loaded long before anyone double-clicks a cell. Nothing to change in your code.

## 2.1.3

### Patch Changes

- Updated dependencies [8a84565]
  - @delightstack/utilities@1.3.1

## 2.1.2

### Patch Changes

- Updated dependencies [3112675]
  - @delightstack/utilities@1.3.0

## 2.1.1

### Patch Changes

- b6db3c7: BottomSheet: snap points mixing pixels and fractions now order by the height they resolve to. `[359, 0.9]` used to sort by raw value (0.9 before 359), so the sheet opened at 90% and a drag could never leave the peek.
- Updated dependencies [b6db3c7]
  - @delightstack/styles@1.3.1

## 2.1.0

### Minor Changes

- ba8a51d: One "selected" colour: new `--color-selected-bg` and `--color-selected-text` tokens (a tint of the action colour by default) style every selected state. An `active` uncoloured Button (outline, transparent, translucent), the chosen option of a ButtonGroup and an `active` ListItem now match, instead of three different grey washes; the accent/error/success/warning variants keep their own colour. A selected ListItem no longer looks like a hovered one (both were the same 6% wash), and hovering it keeps its selected colour.

### Patch Changes

- Updated dependencies [ba8a51d]
  - @delightstack/styles@1.3.0

## 2.0.5

### Patch Changes

- f7da5a4: BottomSheet: a press on a Popover trigger inside the sheet (a menu button) no longer leaves the sheet stuck mid-gesture. The trigger stops its `pointerup`, so the sheet never heard the press end: it followed the next mouse move and ignored every later drag. The sheet now listens in the capture phase, and a mouse moving with no button down ends a press it missed.

## 2.0.4

### Patch Changes

- 460a311: BottomSheet: pulling down from the top of a fully open sheet's content now drags the sheet with the finger (the browser used to take the gesture as a scroll, cancel it, and the sheet read the cancel as a flick and jumped to its next snap down). A press inside a scroller of its own within the content (a chat feed) counts as "at the top" only when that scroller is, so pulling down a scrolled feed scrolls it instead of dragging the sheet. A cancelled gesture, or a finger that comes to rest before lifting, now settles on the nearest snap instead of counting as a flick. The sheet portals into `.portals` rather than straight into `<body>`, so a Popover opened from inside it anchors to its trigger instead of falling to the bottom of the page. A sheet at rest follows its snap's height when that changes (its content grew or shrank, or the snap points moved) instead of staying at the old height. The panel clips its content to its rounded corners.

## 2.0.3

### Patch Changes

- 8a8b068: Popover stays on screen: a popover wider than the room beside its target slides back inside the viewport instead of hanging off the edge (the arrow still points at the target, flattening a corner if it has to), and one too tall for either side of its target takes the roomier side and scrolls inside.

## 2.0.2

### Patch Changes

- 48b822e: Transparent and translucent icon buttons now place their badge on the icon's top-right corner, at a size matched to the icon, with the cutout centred on the badge. Before, a number badge sat over most of a dense icon and its cutout was off-centre, so the glyph showed through around the badge.
- ed31c2d: Popover flips to the other side of its target when it doesn't fit on its own side, even when it is wider than the room beside the target. The browser's `position-try-fallbacks` only flips into a spot that fits on both axes, so a wide popover near the bottom of a narrow pane used to hang off the screen.

## 2.0.1

### Patch Changes

- fb1fb4b: ListItem's ripple now lives inside the row that the press scales, so the ripple and the highlight shrink together instead of showing two different boxes. Checkbox and Radio play their spring animation whenever their state changes, including when a parent sets it (List's checkbox and radio modes, "select all", a group value set from outside). Radio's reduced-motion rules now cover a standalone Radio too. tokens.css turns off the mobile tap-highlight box for the whole page.
- Updated dependencies [fb1fb4b]
  - @delightstack/styles@1.2.1

## 2.0.0

### Major Changes

- d49cb61: `Code` leaves the barrels — DS-13's per-component path, `Corkboard`'s stance applied
  retroactively.

  - **New exports:** `@delightstack/components/display/Code.svelte` and
    `@delightstack/components/display/code-tokens` join the `exports` map.
  - **Removed from the `./display` (and therefore root) barrel:** `Code` and the _value_
    re-export of `tokenizeLine` (the `CodeToken` type re-export stays — types emit nothing).
    The tokenizer's top-level tables defeat Rollup's purity analysis, so a barrel edge to it
    puts ~3KB gzipped into whatever chunk eagerly imports `./display`, whether or not anything
    on that chunk draws code — measured in DelightWrite at +3.6KB of boot the moment its file
    previews (two dynamic imports off the boot path) named `Code` through a barrel, and +4.5KB
    through the file's own graph before the barrel edges were cut.
  - **`./media/Video.svelte` gains a `types` entry** (DS-19's shape: a file export with no
    `types` fails `svelte-check` at the consumer; DelightWrite's video preview hit it).
  - **Migration:** `import Code from '@delightstack/components/display/Code.svelte'` and
    `import { tokenizeLine } from '@delightstack/components/display/code-tokens'`. The editor's
    `CodeBlock` and code-highlight plugin, the docs demos and the example app are updated.

  Breaking for anyone importing `Code`/`tokenizeLine` from a barrel, hence the major.

### Minor Changes

- 1e8efb2: Design audit across the component set.

  - **New:** `Button` `warning` color and `value` prop; `ButtonGroup` segmented mode (`bind:value`, optionally `translucent` for a neutral selected chip); `Table` `column_dividers` (row dividers only by default, softer than the frame); `Stat` `positive="down"` for metrics where lower is better.
  - **Fixes:** hover popovers no longer trap focus; chart lines reach their last point; the command palette highlights the row Enter will run; Rating's half stars lose their seam; DiffViewer aligns line numbers and spaces changed words; the menu-button chevron renders; trailing icons in `Input`/`Select` sit as far from the right edge as from the top and bottom; overlapping `AvatarGroup` skeletons no longer show through each other; `ContextMenu` renders once even when mounted several times.
  - **Toast:** the close button is a small bubble in a "liquid" notch cut into the card's corner (drawn as one SVG shape so the outline follows it).
  - **Polish:** dark-mode surfaces use outlines instead of shadows, tab indicators ease out without overshoot, reduced-motion handling in the remaining animated controls, Calendar, Steps, Avatar, Callout, Progress, Pagination and Code refinements.

- d49cb61: `Corkboard` — a keyboard-navigable, drag-reorderable card grid.

  A flat ordered list laid out as a grid of cards, with the card's content left to a snippet: the
  component contributes the grid, the cursor, the selection and the reorder gestures. Dragging a
  card — or a multi-selection, which moves as one run in screen order — into a gap calls
  `onreorder` with a plan (`ids`, landing `index`, `before`/`after` neighbours) rather than
  mutating anything, and the surrounding cards settle with a FLIP animation. A card marked
  `droppable` also accepts drops onto its middle half, reported as `ondropinto`.

  The keyboard walk is genuinely 2D — `↑`/`↓` step by the laid-out column count, read back off the
  cards, so it agrees with whatever CSS decided — and `mod`+arrows perform the same reorders the
  drag does. Selection reuses the shared model from `selection.ts` (`shift`/`mod` click,
  `shift`+arrows, `mod+a`, `escape`). One tab stop, `aria-current` cursor, a `role="status"`
  announcement named by `label_of`, and keys typed into a control inside a card are left alone.

  Drop geometry is honest about a grid's whole surface. A pointer over the gaps — between cards,
  between rows, in the ragged tail — resolves to the _nearest_ slot (`dropFromPoint`: row from y
  with ties to the nearer band, gap from the cards' midpoints), not to the end of the list. The
  indicator is anchored on the card the pointer's row actually contains, so a slot at a row
  boundary draws after that row's last card rather than before the next row's first; and at the
  grid's outer boundary — where there is no gap to centre in — the bar draws flush inside the
  card's edge instead of overhanging where a scrolling ancestor's `overflow` would clip it.
  Keyboard reorders go through `planKeyMove`, which steps a multi-selection from the run's edge —
  its last card moving toward the end, its first moving toward the front — so `mod`+arrow on a
  selected run means the same move a drag of that run means, never a silent no-op measured from
  the cursor's own other half.

  The grid arithmetic ships as a pure module beside it — `columnCount`, `arrowTarget`, `moveSlot`,
  `planKeyMove`, `insertionIndex`, `planReorder`, `planKeyMove`, `dropOnCard`, `dropFromPoint`.

  **Deliberately no barrel export.** Without a `sideEffects` declaration a barrel's modules ride in
  whatever chunk imports the barrel (DS-13's passenger tax, measured at 4.3KB gzipped of boot for
  this component alone in DelightWrite), so `Corkboard` gets the per-component export path DS-13
  asks for from birth: `@delightstack/components/display/Corkboard.svelte` and
  `@delightstack/components/display/corkboard-model` are in the `exports` map; the root and
  `./display` barrels do not name it.

- d49cb61: `DiffViewer` — a word-level diff of two texts, inline or side-by-side.

  Whole words are marked rather than characters, because prose reflows and a character diff of a
  rewritten sentence is confetti; `granularity` takes `'char'` and `'line'` for the cases where the
  unit is smaller or larger. Line numbers for both sides, a long unchanged stretch collapsed behind
  an expander at `context_lines`, `n` / `p` to step through the changes, and `wrap` /
  `show_line_numbers` / `max_height` for the shape of it.

  A caller that knows which parts of the two documents correspond — blocks paired by a stable id,
  rows paired by primary key — passes `hunks` instead of the two strings, and the alignment it
  worked out is the alignment that gets rendered. That includes a `moved` kind, which a text diff
  can never infer: it is recorded on every row it produces (`moved`, `moved_from`, `moved_to`, and
  `data-moved` in the DOM) and rendered in place with a rule down its leading edge. Drawing the pair
  as a move is not built.

  The alignment inside a changed span is anchored on the text the two sides share: every `equal`
  span lands in exactly one line on each side, and those pairs are the spine. Lines between two
  anchors pair from the top of the gap, so a wholly rewritten line stays one row rather than
  becoming a deletion followed by an insertion — and appending a line to a document leaves the line
  above it alone, which bottom-pairing did not.

  `buildDiffModel` and the rest of `diff-model.ts` are exported from
  `@delightstack/components/display` as a pure module — no runes, no DOM — so the same rows,
  sections and counts can be computed in a Worker or asserted in a test without mounting anything.
  `tokenizeGraphemes` comes with it: `@delightstack/diff` has no character tokenizer, and splitting
  by code point cuts a ZWJ family emoji into six pieces.

  `@delightstack/diff` is a new dependency of the package. It carries the Myers engine, the word
  tokenizer and the HTML renderer, all of which this uses as published — nothing was added to it.

  The diff inherits the type of whatever it sits in (`--diff-font` defaults to `inherit`), so a
  diff of a document is set in the document's own face rather than in a monospace box.

  **Moves are drawn as moves.** A move has two ends and a reader needs both, so a caller that knows
  one happened passes two `moved` hunks sharing `before_index` / `after_index`: one with
  `stub: true`, standing where the old document had the span, and the span itself where the new one
  has it. The span is drawn once, at the destination, labelled with the line it came from; the stub
  is a single dimmed line saying where the text went, with a dashed rule down its leading edge. The
  old side's line numbers go to the stub — that is where the old document put the text — so the
  numbers under a move stay true on both sides. `changed` marks a span that was edited on the way,
  and the word diff runs inside it as usual.

  Colour is not the signal. Both ends carry a `⇅` glyph and an arrow pointing the way the text went,
  because insertions and deletions have already spent green and red and a reader who cannot separate
  those two hues has nothing left to read a third by. `--moved` defaults to `--color-action`:
  `@delightstack/styles` has no info hue on purpose, and informational surfaces there are the action
  colour.

  Rows gained `moved_stub`, `moved_head`, `moved_changed`, `moved_from_line` and `moved_to_line` —
  the last two resolved after layout, so each end can name the other's line whichever way round the
  move landed. `data-moved` is now `from` on the stub and `to` on the span rather than an empty
  attribute; `[data-moved]` selectors are unaffected. A `moved` hunk passed without a stub renders
  exactly as it did before.

  **Two stops per move, and a hue of its own.** `n` / `p` step to the head of each run of change,
  which is right for eight rewritten lines in a row and wrong for a move: its two ends touch
  whenever two adjacent blocks swap, and folding them into one run lands on the stub, says "moved to
  line 3", and then skips line 3. Both ends are always their own stop now, and both are focusable.

  The move colour is derived from `--color-action` with its hue rotated 40° rather than taken as-is.
  Used raw it is the colour of the focus ring, the links and every other interactive affordance on
  the page, so a marked-up region of a document reads as something you can click. `--moved-fg` is a
  new foreground variant with its lightness clamped into a legible band — `--moved` is a surface
  colour and fails 4.5:1 as small type, the same split `--color-action-fg` makes for
  `--color-action`. Measured on the marker: 5.8:1 (chip) and 5.0:1 (stub) in light, 4.9:1 in dark.

  A `moved` hunk with `stub: true` and no `before_index` / `after_index` now throws a `DiffError`
  (`stub_without_indices`) in dev instead of pairing wrongly — the indices are the only thing that
  matches a stub to its span, so every such stub folds onto one key and pairs with the wrong row.

  `DiffViewer.test.ts` is the package's first component test: `render` from `svelte/server` and
  assertions against the markup, for the one thing the pure model cannot answer — which way a move's
  arrows point. See the README's Testing section for when that is the right tool.

### Patch Changes

- 0e77fe0: `BottomSheet`: content taller than the highest snap point scrolls by touch again. A sheet whose top snap was under the full screen height (the common `[0.6, 0.95]`) never counted as fully open, so its content kept `touch-action: pan-x` and an upward swipe dragged the sheet instead of scrolling; the panel was also as tall as the screen, so its last few percent sat off the bottom edge. The panel is now capped at the top snap's height, which makes that snap "fully open" and lines the scroll area up with the bottom of the screen. Also: a sheet with `blocking={false}` no longer sets `aria-modal`, so screen readers can still reach the page behind it.
- 8d69525: Every relative import in the built `dist/` is now a complete ESM specifier.

  The source files imported their siblings the way a bundler lets you — `from './error.helper'`,
  `from './helpers'`, `from './auth.client.svelte'` — and `svelte-package` copies specifiers
  through untouched, so the published `dist/` inherited them. Vite, esbuild and Rollup resolve
  those by probing for extensions and `index` files; Node's ESM loader does not. So the packages
  worked in every bundled context and failed the moment plain Node imported them — a SvelteKit
  SSR render step, a Vitest file that had not inlined the dependency, a one-off script — with
  `Cannot find module`.

  Relative specifiers now carry `.js` (a `.svelte.ts` rune module is `./x.svelte.js`), and
  directory imports name their `index.js`. `scripts/check-dist-specifiers.mjs`, wired into the
  root `build` and `test`, walks every `packages/*/dist/**/*.js` and fails the build on an
  incomplete relative specifier, so this cannot come back. No public API changed.

- d5a93c8: `Modal`: on a phone the body's side padding is 1rem instead of 0.5rem, so fields and text sit at the usual 16px gutter rather than 8px from the screen edge. The in-flow footer's negative margin follows, so its divider still runs edge to edge.
- Updated dependencies [8d69525]
- Updated dependencies [8d69525]
- Updated dependencies [d5e18d9]
- Updated dependencies [a6807b5]
  - @delightstack/diff@1.1.1
  - @delightstack/utilities@1.2.2
  - @delightstack/styles@1.2.0

## 1.10.0

### Minor Changes

- 5f2378c: `Input` takes `autocomplete`, `inputmode`, `autocapitalize` and `spellcheck` and passes them to the native field (input and textarea), so a one-time-code field can ask phones to offer the code (`autocomplete="one-time-code" inputmode="numeric"`) without reaching into the rendered element. A field with suggestions (`options`/`onfilter`) still uses `autocomplete="off"`.

### Patch Changes

- 0a0b2f6: `Table`: the inline cell editor no longer draws the global focus ring as a stray box inside the cell. It reset `outline` but not the `box-shadow` the global `*:focus-visible` rule draws; the cell's own editing ring is the focus cue.
- 350f17d: `Checkbox`: a label with a long description stays beside its box in a narrow container. The text block was sized to its max-content inside a wrapping row, so once the description was wider than the space left it dropped onto its own line under the box; it now shrinks and wraps its text instead.
- 630fce7: `Popover`: a `List` that is the popover's only content takes the popover's corner radius, so its items' hover and active highlights run concentric with the panel. A dense list kept its own smaller radius, and the first and last highlights came out tighter than the panel's corners.

## 1.9.1

### Patch Changes

- e2c3e92: `Tabs` `boxed`: the active thumb shows in dark mode. It used `--color-surface`, which in dark mode is the
  track's own color, so the selection all but vanished. In dark mode the thumb is now a neutral one step
  lighter than the track, with no shadow (a shadow doesn't read on dark); light mode is unchanged.
- e2c3e92: `Tabs`: the selection shows on first paint. The sliding indicator is placed by measuring the active
  tab, which can't happen until hydration, so a server-rendered `Tabs` showed no underline (or, `boxed`,
  no thumb) and faded one in afterwards. Until the indicator is placed, the active tab now draws the same
  mark itself in CSS; the indicator takes over in that same frame, with no fade, and glides as before.
- Updated dependencies [58bc069]
  - @delightstack/styles@1.1.2

## 1.9.0

### Minor Changes

- 7db93be: Input and Select save on commit: when `onchange` returns a promise, the field shows a spinner while it runs, a checkmark when it resolves, and the rejection's message as its error when it fails (cleared on the next edit). A fast save skips the spinner but still gets its checkmark; a newer change supersedes one still in flight. Text inputs commit on Enter or blur, as before.

### Patch Changes

- 097cd06: Range: no stray box around the whole slider when it has keyboard focus. The global focus ring landed on the invisible native input; the thumb's own focus ring is the only one now.

## 1.8.4

### Patch Changes

- 1ec0936: Buttons no longer flash disabled when they appear after the page has hydrated.

  A Button rendered `disabled` until its own effect ran, so a click couldn't land on server HTML
  before its handler was attached. That guard also applied to Buttons created later, on a
  client-side navigation for example. If the browser computed styles before the effect ran, the
  button faded out of its disabled colours over the 300ms background transition, which looked like
  a flash on every page switch. The guard now only applies while the page is first hydrating.

## 1.8.3

### Patch Changes

- 7d4a38b: Modal: a modal without a footer now has the same padding below its content as at its sides (2.5rem on desktop, was 2rem), so the last field no longer sits closer to the bottom edge than to the left and right.
- 7d4a38b: Popover: no more sideways jump as an arrowed popover finishes opening. The arrow shift (which keeps the arrow clear of the rounded corners) was measured from the panel's box while the open animation was still scaling it, then re-measured at full size; it now measures the laid-out box with the running transform taken out, so both agree.

## 1.8.2

### Patch Changes

- 2dc1c9c: Selected Button and focused field contrast:

  - Selected (`active`) outline and transparent Buttons get their own, deeper wash instead of sharing the hover tint. They no longer look merely hovered in a ButtonGroup, and they stay visible with a dark brand color in dark mode. Hovering a selected button no longer fades it back to the hover tint.
  - Icon-only end buttons in an attached ButtonGroup split their extra width across both sides (slightly more on the rounded end), so the icon sits centered in its segment instead of being pushed toward the group's middle.
  - Input and Select draw their focus border and floated label in `--color-action-fg` instead of `--color-action`, so focusing a field brightens it in dark mode rather than dimming it.

- Updated dependencies [2dc1c9c]
  - @delightstack/styles@1.1.1

## 1.8.1

### Patch Changes

- d2d430e: Tabs: light text on the active tab when `pills` and `boxed` are combined

  With both variants on, the active tab is filled with the action color (the pill), but the boxed
  variant's dark active text came later in the stylesheet and won, leaving dark text on a dark fill.
  The boxed text color now applies only when `pills` is off.

## 1.8.0

### Minor Changes

- b9668c0: `ThemeToggle` now applies the theme through `data-theme` on `<html>` instead of an inline `color-scheme`, so it works in production builds.

  Vite's default CSS minifier, Lightning CSS, lowers every `light-dark()` in `@delightstack/styles` to `var(--lightningcss-light, …) var(--lightningcss-dark, …)`. Only the stylesheet's own `color-scheme` rules set those variables (the `html` rule, the `prefers-color-scheme: dark` query and the `[data-theme]` rules), so the inline style the toggle wrote did nothing. In a production build the page followed the OS and the toggle only swapped its icon. Dev builds don't lower `light-dark()`, which is why the bug only showed in production.

  The toggle now sets `data-theme="light"` or `data-theme="dark"` for an explicit choice and removes the attribute for auto, the mechanism the styles README documents.

  **New prop `apply_theme`** (default `true`). Set it to `false` for a display-only toggle, such as a demo or preview: it still cycles, stores the choice and updates its own icon and label, but never touches `<html>`. The docs site's ThemeToggle demos use it, since a second toggle that removes `data-theme` for auto would strip the attribute Starlight's chrome depends on.

  **Migration:** if you copied the old anti-flash `<head>` script from the docs, change its `style.colorScheme` write to `document.documentElement.dataset.theme = saved` for a saved `light` or `dark` (the ThemeToggle docs have the new script). A leftover inline `color-scheme` overrides `data-theme` in dev and puts native controls on the wrong scheme in production. A page that keeps its own resolved `data-theme` on `<html>` (Starlight does) will see the toggle remove it when the choice is auto, so give every toggle other than the one in charge `apply_theme={false}`.

### Patch Changes

- Updated dependencies [2721e99]
  - @delightstack/utilities@1.2.1

## 1.7.0

### Minor Changes

- ddc93dc: Multi-select: a shared selection model

  A shared selection model, so a list-shaped component gets the whole multi-select gesture set
  without reinventing the part everyone gets wrong.

  **`selection.ts`** — a pure model, exported as `applySelection`, `extendSelection`,
  `selectionGestureOf`, `selectionSelectAll`, `clearSelection`, `selectionFromIDs` and
  `EMPTY_SELECTION`. No runes, no DOM: a caller passes the state it holds, the ids on screen
  in the order they are on screen, and the gesture, and gets a new state back. That makes it
  usable from `Tree`'s `$bindable` array, from `Table`'s row selection or from a consumer's
  own state, and it makes the rules testable without mounting anything.

  The part it exists for is the **anchor**. A range is measured from the item the user last
  committed to, and that item stays put while shift-clicks re-range around it — so a second
  shift-click narrows the range instead of ratcheting it outward, which is what happens when
  "the last id in the array" is treated as the anchor. `mod`-click moves the anchor even when
  it deselects, because the next range is measured from the last thing pointed at whether or
  not it survived the click.

  **`Tree`** now uses it whenever `multi_select` is set, which adds the keyboard half of
  multi-select to the pointer half it already had: `shift+↑/↓` extends the range from the
  cursor, `mod+a` selects everything visible, and `escape` clears — claimed only when there is
  a selection to drop, so `escape` still reaches the drawer or modal the tree is inside the
  rest of the time. Selected ids now come back in screen order however the selection was
  built, and a range no longer keeps rows outside it.

## 1.6.0

### Minor Changes

- be57fd5: `Tree`: a bindable `focused` prop, type-ahead, and keys typed into a control are left alone

  - `bind:focused` exposes the node the keyboard cursor is on. Focus and selection are
    separate in a tree — the arrows move the cursor and `Enter` selects — so an action
    outside the tree ("new sibling of the current node", rename, context menu) had no way
    to name the node the user is actually on.
  - Typing printable characters jumps to the next node whose label starts with them,
    which is the one list behaviour every native tree has and this one did not. The
    buffer resets after 700ms and repeating a single character cycles the matches.
  - Keystrokes and clicks that originate inside an `<input>`, `<textarea>`, `<select>`
    or a `contenteditable` element are no longer claimed by the tree, so a control
    rendered by the `node_content` snippet keeps its own arrows, `Home`/`End` and
    `Enter`. An inline rename field was previously unusable.

### Patch Changes

- 9161971: `Tree`: collapsed branches are no longer rendered

  - The tree mounted every descendant it was given, expanded or not. A 10,000-node
    tree with two rows on screen put 10,520 `<li>` and 54,680 elements in the
    document, and every keystroke then paid for all of them: one arrow press cost
    ~28ms of main thread where the same press on the same tree now costs ~2ms.
    Collapsed branches are mounted when they open and unmounted once the closing
    animation has run, so DOM size follows what is open rather than how much data
    was handed in — the same fixture is now 20 `<li>` and 140 elements.
  - The expand animation grows `grid-template-rows: 0fr → 1fr`, which needs the
    rows to exist and their collapsed state to be committed before the open state
    is applied. Opening therefore takes two steps a style pass apart rather than
    one, and reduced motion skips straight to the open state as it did before.
  - Nothing changes for a consumer who was not hitting this: props, events and
    bindings are untouched, and a tree small enough to mount whole renders the same
    DOM once it is open. Code that reaches into the tree with `querySelector` will
    only find rows inside open branches.

## 1.5.2

### Patch Changes

- Updated dependencies [a3e0a38]
  - @delightstack/utilities@1.2.0

## 1.5.1

### Patch Changes

- Updated dependencies [d86752e]
  - @delightstack/utilities@1.1.0

## 1.5.0

### Minor Changes

- 9f90d3f: Video: lazy poster loading via a new `lazy` prop (default `true`).

  A bare `poster` attribute is fetched by the browser's preload scanner the moment the HTML is parsed — every below-fold player's poster joins the initial page load (on a page with a dozen inline players that's easily 1–2MB of screens-away JPEGs competing with the critical path). The poster attribute is now withheld until the player nears the viewport, riding the same one-shot ~150%-margin intersection observer the HLS attach gate already uses; play intent and `autoplay` also reveal it immediately, and platforms without IntersectionObserver fail open. Server-rendered HTML omits the poster while `lazy` is on, which is what keeps it out of the preload scanner. Set `lazy={false}` for above-the-fold players whose poster must paint with the first render (this restores the old behavior, poster present in SSR HTML included) — mirrors `Image`'s `lazy` prop, which also defaults to `true`.

## 1.4.1

### Patch Changes

- e5e9c4d: Gallery: stop thumbnail load handlers from firing after their tile is destroyed.

  The grid thumbnail `<img>`/`<video>` cleared their fade-in state from `onload`/`onloadeddata`/`onerror` attributes, which read the per-item `{@const key}` derived. A thumbnail still in flight when its tile unmounts (navigating away from a page, an item leaving the list) fires that media event on the now-detached element, so the handler ran after the item's derived was destroyed — logging `derived_inert` ("Reading a derived belonging to a now-destroyed effect") and writing state outside of Svelte's batch, which could in turn trip `invariant_violation: Batch has scheduled roots`.

  The listeners now live in an attachment that captures the key as a plain string and removes them on teardown, so nothing runs after the tile is gone. Teardown also drops the key from the fading set, so an item that leaves and later returns can't get stuck at zero opacity.

## 1.4.0

### Minor Changes

- 311531c: Gallery: animated video posters and a controllable outside gap.

  - **`poster_video` item field.** When set, grid/masonry/list thumbnails render a muted looping `<video>` instead of the poster `<img>`. This gives animated-image content (GIF/animated AVIF) with a video twin a hardware-decoded path in gallery tiles — animated images are decoded in software frame by frame, while an equivalent AV1/H.264 mp4 rides the hardware decoder. The tile video loads nothing until it nears the viewport (`preload="none"` plus an intersection observer), plays only while near, pauses when scrolled away, and under `prefers-reduced-motion` never plays (only a still first frame is fetched). `poster` (when also set) is used as the `<video poster>` while it loads, and the thumbhash blur/fade-in behaves exactly as it does for image tiles.
  - **`outside_gap` prop** (`boolean | undefined`, default `undefined` = "auto") controls the padding around the grid/masonry/masonry-row layouts that matches the interior gap. `true` always pads (the old behavior), `false` never pads, and auto keeps the gap only when the gallery is full-bleed — inside a narrower container the padding read as the gallery failing to fill its container, so auto drops it there. Auto is resolved in pure CSS (a clamp step function comparing the containing block against `100vw`, with 32px of slack for a classic desktop scrollbar), so it tracks resizes with no script.

## 1.3.0

### Minor Changes

- 7bb92d9: Gallery/Carousel: `custom` items are now first-class media. They get the same pinch-zoom / double-tap-zoom / wheel-zoom mechanics as images — the zoom matrix was already applied to the slide's content element generically, but `isScalable()` hard-excluded `custom`, which also made the documented `disable_zoom` escape hatch a no-op for the one type it was written for. A custom item that handles its own zoom still opts out with `disable_zoom`. Gallery grid/list thumbnails also no longer render an empty type-badge disc over `custom` items: the badge only appears for types that actually have an icon (video, pdf, embed, panorama).

## 1.2.1

### Patch Changes

- 87c4ff1: Video: keep the big play button clear of the title chrome on short players. When a `title` is set, the resting controls (title + control bar) own the bottom ~78px of a paused player — on a short player the centred 76px play button sank into that band. The button now lives in its own height-queryable layer: at ≤260px tall it recentres in the picture area above the chrome and steps down to 56px, and at ≤180px it steps down again to 44px. Players without a title, and tall players with one, are unchanged.

## 1.2.0

### Minor Changes

- e1076ea: Video: HLS sources now honor `preload`. Previously an HLS video attached its stream on mount — downloading the hls.js chunk, the manifest, and the first segments even with `preload="none"` and even far off-screen. Attachment is now gated: `preload="none"` defers all network activity until playback is actually requested (the play intent attaches the stream and starts playback in one click); `preload="metadata"`/`"auto"` attach once the player nears the viewport (IntersectionObserver, 150% margin, fail-open where IO is unavailable); `autoplay` still attaches immediately. Pre-play seeks on a deferred stream lift the gate so metadata can resolve, and changing `src` after attach still re-attaches as before.

### Patch Changes

- c7cddf1: Fix `Video` silently failing to play HLS in Chrome 150+. The player decided whether to use the browser's own HLS support by asking `canPlayType('application/vnd.apple.mpegurl')` and treating any non-empty answer as yes. Chrome 150 changed its answer from `''` to `'maybe'` while remaining unable to play a playlist, so every Chrome user got the playlist handed straight to the media element, which stalls at `readyState 0` and never fires an `error` — no playback, no error state, just a poster that does nothing when pressed. This affected `Gallery` and `Carousel` video slides too, since they render `Video`.

  Native playback now additionally requires the absence of Media Source Extensions, a combination that only holds on Apple's media stack. Everywhere MSE exists — including desktop Safari — hls.js drives the stream, which is the order hls.js's own docs prescribe. iPhones still take the native path and still never download hls.js. If hls.js declines the platform after loading, the element is tried as a last resort rather than going straight to an error.

## 1.1.1

### Patch Changes

- 7252eb4: Gallery's fullscreen caption no longer sits on top of a video's player controls. On a video slide the caption is no longer an overlay at all — Gallery hands it to the player, which draws it as part of its own chrome: directly above the control bar, under the same scrim, so one gradient carries caption and controls together instead of two scrims meeting in a visible seam. It appears and fades with the controls, so it's gone once playback runs and the pointer goes idle, and back on pointer move or pause. Image and PDF slides keep the bottom-pinned caption they had.

  Video gained a `title` prop for this (a short caption shown with the controls, distinct from the `captions` subtitle tracks), and Carousel a `caption_display` prop that forwards an item's caption to the player.

## 1.1.0

### Minor Changes

- fc32c0c: CommandPalette supports async command sources and external query control. A new `onquery` callback fires whenever the search query changes so a parent can fetch results from a server (debouncing is the parent's responsibility). Commands marked `dynamic: true` are treated as pre-filtered by their source: while a query is present they bypass the fuzzy filter and render, in the order given, after the scored static matches — title highlighting still applies to confident (non-fuzzy) matches. A `loading` prop shows "Searching…" instead of "No results found" while an external source is in flight. The `query` is now a bindable prop so a parent can prefill it (e.g. from a deep-link URL param) or mirror it into the URL; it resets when the palette closes rather than when it opens, so a prefill set alongside `open = true` survives.

### Patch Changes

- 12d7e4b: Fix low-contrast action-colored text and icons (most visibly in dark mode) when the brand seed is dark. `--color-action` is a _surface_ token — its lightness is clamped to a mid band (dark 0.4–0.6) so it reads as a fill under `--color-action-text`. Several components were using it directly as a **foreground** color on the neutral page/card background, which only stays legible when the seed happens to be light: the default `#10a6c4` seed squeaks past AA at ~4.9:1, but a dark seed lands at the clamp floor and drops to ~2:1 (failing WCAG AA).

  New semantic tokens `--color-action-fg` / `--color-accent-fg` (styles) provide a lightness-lifted foreground — the same lift the outline `Button` already applies to its own text — so accent text/icons stay ≥4.5:1 regardless of how dark `--color-primary` is. Components now use them wherever action/accent is text or an icon on a neutral surface: `Tabs` (active label + underline indicator), `Callout` (icon/title/dismiss/accent-bar, via a derived `--callout-fg`), `Stat`, `Code`, `PDF`, `Table` (pending status), `Fieldset` (hover), `FileUpload` (browse link), and `Toast` (info/loading). Paired backgrounds, borders, and focus rings still use `--color-action` unchanged.

- b8e988d: Button labels no longer wrap onto multiple lines when a flex container squeezes the button (`white-space: nowrap` on the base style). SplitPane pane bases now account for the divider's fixed 4px cross size — previously the two panes summed to a full 100% with grow/shrink locked to 0, pushing the second pane past the container's `overflow: hidden` edge and clipping ~4px of its content (e.g. right-aligned buttons losing their rounded corner); collapsed states reserve the divider space too.
- 96ab89a: CommandPalette's search input no longer shows a stray focus ring. The global `*:focus-visible` rule puts a 1px `box-shadow` on any keyboard-focused element, and the palette auto-focuses its input on open — the input reset `border` and `outline` but not `box-shadow`, so the ring drew an awkward box inside the already-framed palette. The input-wrapper's bottom border remains the focus cue.
- 2cedf54: Bug fixes across the library: Modal no longer fires `onclose` twice when closed via Escape/backdrop/X; Calendar guards `time_slot_interval <= 0` instead of freezing the tab; Avatar no longer crashes on whitespace-only names; Breadcrumbs escapes `<` in its JSON-LD script so item labels can't inject markup (XSS); Timeline infinite scroll re-arms after each load instead of firing exactly once; pie/donut Chart legends now toggle individual slices (they previously toggled datasets, leaving single-dataset legends inert); Steps unregisters steps on unmount so dynamic step lists keep correct indices; PDF download handles typed-array sources correctly. Context-driven components (ButtonGroup, Accordion, List, Timeline, Steps, Radio, Fieldset, FileUpload, Tabs, CommandPalette) now expose live prop values through their contexts instead of mount-time snapshots, so prop changes propagate to children without a re-sync tick.
- 90a9b4b: ContextMenu keeps its items mounted while the popover plays its close animation — previously the list unmounted the instant the menu state cleared, leaving an empty panel visibly scaling out. Breadcrumbs crumb Buttons (and the skeleton cells) now inherit the nav's `size-N` font instead of pinning `--control-font-1`, so at any non-default size the clickable crumbs match the current-item span; the current item's inline padding also now matches the sibling buttons (0.55em, 0.4em when dense).
- 0549bda: Press (`:active`) effects on large, full-width elements (Table rows, ListItems, Tree rows, Accordion headers, CommandPalette items, Select options) now use a two-axis scale instead of a uniform ratio: horizontally the element gives up a fixed `--press-shrink` (new token, default 20px) of width no matter how wide it is — computed as `1 - tan(atan2(var(--press-shrink), 100cqi))` — so a full-page row's edges never pull in by ~9% of a huge width; vertically it squashes by `--press-scale-y` (new token, default 0.85), which is what makes the press read as a press. All of these also share a consistent 2px downward nudge. Small controls (Button, chips, Tabs, Checkbox, etc.) are unchanged. Table's drag-lift start scale mirrors the new formula from the scroller width. Accordion headers now also play the standard ripple on click, matching ListItem/Button.
- 7d80054: Fix `Popover` mispositioning after re-anchoring: when `ref_element` changed while the popover was open, the previous element kept its `anchor-name` (it was only cleared on outro-end). With several elements sharing the popover's anchor name, CSS anchor positioning resolves to the last one in DOM order, so the panel could attach to a stale element — while the JS-positioned arrow still pointed at the current one. The anchor-name is now released from the old element the moment the popover re-anchors; closing still keeps it through the outro.
- 6596fd5: Tabs: vertically center the tab badge count. The badge flex-centers its content's line box, but a digit's ink sits low inside a `line-height: 1` box (the font's ascent+descent overflow it asymmetrically), so the number read a hair low. The count is now wrapped in an inner element trimmed with `text-box-trim: trim-both; text-box-edge: cap alphabetic`, so the box hugs the glyph and the flex centering lands on the ink itself. Progressive enhancement — browsers without `text-box` support keep the previous rendering.
- Updated dependencies [12d7e4b]
- Updated dependencies [0549bda]
- Updated dependencies [0c92f48]
  - @delightstack/styles@1.1.0
  - @delightstack/utilities@1.0.1

## 1.0.1

### Patch Changes

- 7334e7a: Input: make props and modes compose correctly. Autocomplete now works in `multiple` (chips) mode — typing in the chip draft opens and filters the panel (static `options` and async `onfilter`), Enter/click adds the suggestion as a chip (falling back to a raw chip when nothing matches), the panel stays open for picking several in a row, and already-added options are hidden. Also fixed: `multiple` with an undefined initial value fell through to a plain text input; `readonly` chips could still be removed via the remove button or Backspace; `type="number"` + autocomplete never opened the panel while typing and selection stuffed a label string into the numeric value; panel selection didn't sync the Form context value; the floating label overlapped an uncommitted chip draft on blur; and `maxlength`/`show_counter`/`mask`/`clearable` now apply to the chip draft. The chip input also gained the combobox ARIA wiring the single input already had.

## 1.0.0

### Major Changes

- 8420739: First stable release (1.0.0). Also surfaces `@delightstack/editor` in the agent-facing `SKILL.md` (adds an editor callout under "Beyond components") and fixes a stale `/stack/overview.md` docs link left over from the 2026-06 docs restructure.

### Patch Changes

- Updated dependencies [8420739]
  - @delightstack/styles@1.0.0
  - @delightstack/utilities@1.0.0

## 0.2.0

### Minor Changes

- **Number stepper — compact footprint:** the increment/decrement buttons keep their full-size (~field-height) touch targets but pull together and into the field's end padding, roughly halving the pair's visual width.
- **Select — empty option values:** an option whose value is `''`, `null`, or `undefined` now empties the field. At rest the trigger reads as unselected (fixing the label/value double-render when the value matched an empty-string option); while the label is floated, the chosen empty option's label shows placeholder-styled so picking e.g. "None" gives visible feedback instead of looking like a no-op.
