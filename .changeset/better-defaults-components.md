---
'@delightstack/components': minor
---

New components: `Badge`, `Drawer`, `HelpTip` and `Kbd`. `SKILL.md` has recipes for page headers, cards and empty states.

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
