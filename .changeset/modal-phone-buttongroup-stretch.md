---
'@delightstack/components': minor
---

- ButtonGroup: `stretch` fills the parent's width, with the buttons sharing it equally (segmented controls too).
- Modal: on a phone it fills the screen, with no strip of page under it. `width`, `height`, `max_width` and `max_height` shape only the desktop panel, so a sized modal no longer needs `!important` to fill a phone. `backdrop_color` (or the `--modal-backdrop` token) colors the veil behind it.
