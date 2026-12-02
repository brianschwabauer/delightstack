---
'@delightstack/editor': minor
---

Treat document URLs as untrusted, fix several editing bugs, and make the editor chrome usable from the keyboard.

- New `isSafeURL(url, kind)` (exported from `@delightstack/editor` and `/render`) is the one URL check for links (`http:`, `https:`, `mailto:`, `tel:`, relative), images (plus `blob:` and `data:image/`), video and audio (plus `blob:`) and embeds (`https://` with a host only; `https:/path` and `https:path` are rejected). It strips control characters and whitespace before reading the scheme.
- `renderHTML` renders a link with a rejected `href` as plain text and drops an image, gallery item, video, audio, file or embed with a rejected source. Embeds need an `https://` URL and get `referrerpolicy` and the same `sandbox` as the live embed block (now including `allow-forms` and `allow-popups-to-escape-sandbox`). Image and gallery `width`/`height` are emitted only when they are finite positive numbers.
- The link mark's HTML parsing, the markdown parser, URL pastes, the link editor and the media/file/embed blocks' HTML parsing all apply the same check. Pasted `<iframe>`s now need an `https:` source. The live editor no longer puts an unsafe `href` on a link or a file block, and the image, video, audio, file and embed blocks drop an unsafe source when serialising to the DOM or clipboard HTML.
- `link.validate` is now called, after the built-in check, wherever a link is added. New `editor.validateLink(href)` runs both.
- With a `history` factory installed, `setContent()` replaces the document through a transaction instead of building a fresh state, so the factory's plugin state survives.
- Dragging a block by the gutter handle keeps its `block_id`.
- "Turn into" between bullet, numbered and to-do lists no longer throws, and keeps `block_id`s.
- Markdown: `snake_case_words` stay plain, inline code carries no other marks, an unsafe link stays text, and indented list items nest. Typing `[x] ` checks the new to-do item.
- Toggling read-only no longer empties code blocks.
- `editor.destroy()` aborts in-flight uploads and revokes their blob previews.
- Toolbar, floating menu, link editor, block toolbar and quick-start buttons respond to Enter and Space. `Mod-k` opens the link editor on a text selection. The slash and "+" menus expose the highlighted option through `aria-activedescendant`. The link editor marks a refused URL as invalid instead of storing it.
- The mobile toolbar stays open while its "+" menu is in use.
- The server-rendered preview in `<Editor>` uses the live editor's typography, so nothing shifts when it mounts.
- New optional props: `Toolbar` `onmenutoggle`, `CommandMenu` `id`.
