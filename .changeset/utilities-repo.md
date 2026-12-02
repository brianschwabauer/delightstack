---
'@delightstack/utilities': minor
'@delightstack/styles': patch
'@delightstack/components': patch
'@delightstack/presence': patch
'@delightstack/images': patch
---

utilities: `createDevRpcHandler(request, bindings, env)` now takes the worker env as a third argument and answers 404 unless `env.DEV` is `true` or `'true'`; pass `env` and set `DEV=true` in `.dev.vars` to keep the local RPC bridge working. `DelightError` no longer imports zod: it recognises Zod errors by shape, and `parseSchema` accepts any schema with a `parse` method (zod is no longer a dependency). `generateID` and `generateTimestampID` use `crypto.getRandomValues` with unbiased selection (falling back to `Math.random` only where the platform refuses it, such as a Cloudflare Worker's module scope), and timestamp IDs never sort before an earlier ID from the same process. The `tooltip` attachment now shows on keyboard focus (`:focus-visible`, including focus inside a wrapper host), hides on blur and Escape, describes its host with `aria-describedby` only while showing (on the single control inside a role-less wrapper), and names only an unnamed button or link with `aria-label`, so a labelled input keeps its label. `mutationObserver` observes children, attributes and text by default (it threw before), accepts `options`, and debounces for real. Also fixed: `hexToRgb` for `#rgb`/`#rgba`/`#rrggbbaa`, the OKLCH to RGB round trip, `parseUrl` keeping an explicit `http://`, `encodeWebsafeBase64` with non-Latin-1 text (now UTF-8; `decodeWebsafeBase64` falls back to one character per byte for data that isn't valid UTF-8, so binary and older Latin-1 values still decode), `ripple` on the Space key, `fitText` re-arming its observers, `truncateText` working on text instead of HTML, `onDragDropFile` calling `onDrag(true)` when the target changes, reading folders past 100 entries, and drawing its indicator with existing tokens.

styles: `global.css` no longer references the undefined `--link` variable.

components, presence: `.svelte` subpath exports now carry a `types` condition; components no longer lists a nonexistent `src/lib` in `files`.

images: drop the unused `zod` dependency.
