# @delightstack/presence

## 3.0.1

### Patch Changes

- 9e06ebd: Published straight from the repository's release workflow with npm trusted publishing, without a stored token.
- Updated dependencies [8034b1f]
- Updated dependencies [9e06ebd]
  - @delightstack/auth@2.0.1
  - @delightstack/utilities@2.0.1
  - @delightstack/websocket@3.0.1

## 3.0.0

### Patch Changes

- bcfa9d4: `presence.start()` no longer subscribes the `$effect` that calls it to the connection, the page, or the local user's cursor, status and focus. Before, the documented `$effect(() => { presence.start(); return () => presence.destroy(); })` re-ran on every cursor move and reconnect, so each move sent `presence:remove`, `presence:update` and `presence:request` and skipped the cursor throttle.

  `presence.destroy()` no longer drops `onReaction` and `onChange` subscriptions. Components that subscribed (such as `<Reactions>` and `fieldPresence`) keep receiving events after the client stops and starts again, and still unsubscribe themselves when they unmount.

  Cursor moves stay throttled after the local user signs in or changes their profile. Before, the first identity change made the client re-announce on every later `setCursor`, sending a full update at once for each move instead of at most one per `cursor_throttle_ms`.

- Updated dependencies [dbb2951]
- Updated dependencies [e1c7472]
- Updated dependencies [f227918]
  - @delightstack/auth@2.0.0
  - @delightstack/utilities@2.0.0
  - @delightstack/websocket@3.0.0

## 2.1.2

### Patch Changes

- 2d3fc7d: Depend on other delightstack packages by caret range instead of an exact version, so an app gets one copy of each (one `DelightError` class, so `instanceof` checks work across packages).
- Updated dependencies [2d3fc7d]
- Updated dependencies [a3b6364]
- Updated dependencies [91cf8f5]
- Updated dependencies [22e5232]
- Updated dependencies [7e7aebf]
  - @delightstack/auth@1.7.4
  - @delightstack/websocket@2.5.0
  - @delightstack/utilities@1.5.0

## 2.1.1

### Patch Changes

- Updated dependencies [6bfd061]
  - @delightstack/utilities@1.4.1
  - @delightstack/auth@1.7.3
  - @delightstack/websocket@2.4.1

## 2.1.0

### Minor Changes

- c169672: crdt: the ProseMirror undo plugin no longer frees its `UndoManager` when the editor reconfigures its plugins; it frees it when the view is destroyed or the state stops holding it. `applyUpdate()` refuses an update over `MAX_INLINE_BLOB_BYTES` with `update_too_large` (413) before importing it, and rebuilds the live document from storage if the log write fails (`update_not_persisted`). The `error` message gains an optional `op_id`: the client drops that update from its outbox instead of resending it forever. `CrdtClient.last_error` says why `sync_state` is `error`, and the error now clears once a document is synced again (a reset or a local storage failure stays until the document is purged or reopened). OPFS write failures are recorded as `write_error` and reported as `storage_write_failed` instead of being swallowed. `compact()` skips with `snapshot_too_large` when a snapshot it needs cannot fit in a SQLite row, instead of throwing on every run.

  presence: the server pins each update's and reaction's `user.id` (and `name` / `image` when the session has `user_name` / `user_image`) to the websocket session, and scopes every presence id to its connection as `${ws_session_id}:${presence_id}`, so a client can only update or remove its own presence. A closing connection's presences are removed with one `presence:remove` carrying `ws_session_id`, which also works after the Durable Object hibernated. Deploy the server and client together: an older client shows its own scoped echo as a peer. Peers are pruned by when they were last heard from on the local clock, not by the sender's clock. Components use `@delightstack/styles` tokens instead of colour literals, pick black or white text for each user's colour, and show shadows in light mode only.

  diff: `tokenizeWords` splits Thai, Lao, Khmer and Myanmar at word boundaries and keeps Korean words whole, using `Intl.Segmenter` when the runtime has it. Other scripts tokenize exactly as before. The performance test budgets now use the fastest of five runs against a 300 ms ceiling, and `diffLines` gained a scaling test.

### Patch Changes

- 6e97deb: utilities: `createDevRpcHandler(request, bindings, env)` now takes the worker env as a third argument and answers 404 unless `env.DEV` is `true` or `'true'`; pass `env` and set `DEV=true` in `.dev.vars` to keep the local RPC bridge working. `DelightError` no longer imports zod: it recognises Zod errors by shape, and `parseSchema` accepts any schema with a `parse` method (zod is no longer a dependency). `generateID` and `generateTimestampID` use `crypto.getRandomValues` with unbiased selection (falling back to `Math.random` only where the platform refuses it, such as a Cloudflare Worker's module scope), and timestamp IDs never sort before an earlier ID from the same process. The `tooltip` attachment now shows on keyboard focus (`:focus-visible`, including focus inside a wrapper host), hides on blur and Escape, describes its host with `aria-describedby` only while showing (on the single control inside a role-less wrapper), and names only an unnamed button or link with `aria-label`, so a labelled input keeps its label. `mutationObserver` observes children, attributes and text by default (it threw before), accepts `options`, and debounces for real. Also fixed: `hexToRgb` for `#rgb`/`#rgba`/`#rrggbbaa`, the OKLCH to RGB round trip, `parseUrl` keeping an explicit `http://`, `encodeWebsafeBase64` with non-Latin-1 text (now UTF-8; `decodeWebsafeBase64` falls back to one character per byte for data that isn't valid UTF-8, so binary and older Latin-1 values still decode), `ripple` on the Space key, `fitText` re-arming its observers, `truncateText` working on text instead of HTML, `onDragDropFile` calling `onDrag(true)` when the target changes, reading folders past 100 entries, and drawing its indicator with existing tokens.

  styles: `global.css` no longer references the undefined `--link` variable.

  components, presence: `.svelte` subpath exports now carry a `types` condition; components no longer lists a nonexistent `src/lib` in `files`.

  images: drop the unused `zod` dependency.

- Updated dependencies [04ea037]
- Updated dependencies [09b2127]
- Updated dependencies [6e97deb]
  - @delightstack/auth@1.7.0
  - @delightstack/websocket@2.3.0
  - @delightstack/utilities@1.4.0

## 2.0.7

### Patch Changes

- Updated dependencies [9c89d53]
  - @delightstack/utilities@1.3.3
  - @delightstack/auth@1.6.1
  - @delightstack/websocket@2.2.6

## 2.0.6

### Patch Changes

- Updated dependencies [8cd1437]
- Updated dependencies [0964acc]
  - @delightstack/auth@1.5.1
  - @delightstack/utilities@1.3.2
  - @delightstack/websocket@2.2.5

## 2.0.5

### Patch Changes

- Updated dependencies [8a84565]
  - @delightstack/utilities@1.3.1
  - @delightstack/auth@1.4.3
  - @delightstack/websocket@2.2.4

## 2.0.4

### Patch Changes

- Updated dependencies [3112675]
  - @delightstack/utilities@1.3.0
  - @delightstack/auth@1.4.2
  - @delightstack/websocket@2.2.3

## 2.0.3

### Patch Changes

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

- Updated dependencies [8d69525]
  - @delightstack/auth@1.4.1
  - @delightstack/utilities@1.2.2
  - @delightstack/websocket@2.2.1

## 2.0.2

### Patch Changes

- Updated dependencies [2721e99]
  - @delightstack/utilities@1.2.1
  - @delightstack/auth@1.2.2
  - @delightstack/websocket@2.1.9

## 2.0.1

### Patch Changes

- Updated dependencies [a3e0a38]
  - @delightstack/utilities@1.2.0
  - @delightstack/websocket@2.1.6
  - @delightstack/auth@1.2.1

## 2.0.0

### Patch Changes

- Updated dependencies [d86752e]
  - @delightstack/websocket@2.0.0
  - @delightstack/auth@1.2.0
  - @delightstack/utilities@1.1.0

## 1.0.1

### Patch Changes

- Updated dependencies [2d631f4]
- Updated dependencies [1faece7]
- Updated dependencies [16f9b7f]
- Updated dependencies [0c92f48]
  - @delightstack/auth@1.0.1
  - @delightstack/websocket@1.0.2
  - @delightstack/utilities@1.0.1

## 1.0.0

### Major Changes

- 8420739: First stable release (1.0.0). The DelightStack packages now version together at a coordinated, stable 1.0. This bump declares the public API of each package stable; individual packages may not have changed since their previous release.

### Patch Changes

- Updated dependencies [8420739]
- Updated dependencies [8420739]
  - @delightstack/auth@1.0.0
  - @delightstack/utilities@1.0.0
  - @delightstack/websocket@1.0.0
