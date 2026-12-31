# @delightstack/images

## 2.0.2

### Patch Changes

- 84cd4fa: `createImageHandle`: a request for a picture that is still being processed waits for it, for up to a minute, instead of answering "Image not found". A page that shows a photo seconds after its upload no longer keeps that box until it is reloaded.

## 2.0.1

### Patch Changes

- 9e06ebd: Published straight from the repository's release workflow with npm trusted publishing, without a stored token.
- Updated dependencies [bf652ef]
- Updated dependencies [9e06ebd]
  - @delightstack/database@4.0.1
  - @delightstack/utilities@2.0.1

## 2.0.0

### Major Changes

- 918bf61: Phone photos stored sideways with an EXIF orientation now get an upright ThumbHash and an upright avatar. The container turns a still picture upright once, before colors, ThumbHash, avatar crop and variants, so the placeholder has the same aspect ratio as the variants and the avatar crop no longer fails or comes out on its side. The compressed original strips or keeps metadata exactly as before.

  A picture that fails for a reason other than the file itself (the container is unavailable, processing timed out) is no longer retried at once. It waits 10 s after the first failure, then 20 s, 40 s and 80 s, so a container rollout no longer fails every picture uploaded during it. The alarm is armed for when the next one is due, and never pushes back an earlier alarm set by something else. `retry(id)` still tries again at once.

  `processImage()` (Mode 2) writes each file's variants to a folder named after its key without the extension: `uploads/a.jpg` now writes `uploads/a/default`, `uploads/a/thumbnail` and `uploads/a/original` instead of `uploads/default`, so two files in one folder no longer overwrite each other. Apps that read Mode 2 output by building keys themselves must add the file's name to the path; apps that use the returned `variants[].key` need no change.

  The README Quickstart now matches the package: `ImageProcessorContainer` is imported from `@delightstack/images/worker`, there is no `alarm()` override (the integration registers itself), and images are shown with `toImageProps()` and `<Image>` from `@delightstack/components`.

  `imageProcessing()` no longer takes a `storage` option: it arms the alarm through the database's `armAlarm()`, the same path the database's own alarm work uses, so the two can't overwrite each other's times. Remove `storage: ctx.storage` from your `imageProcessing()` call.

  A failed picture's retry no longer moves an alarm that another part of the database armed for "now" ten seconds later. This comes with the matching `@delightstack/database` release; nothing changes in your app.

  `imageProcessing()` now types its `db` parameter as `DatabaseServer<Record<string, Database.Table>>` instead of `DatabaseServer<any>`, and `defineImageTable()`'s `customFields` callback returns `Record<string, unknown>`; any `DatabaseServer` subclass and any custom-fields callback still fit, so nothing changes in your app.

  `decodeThumbHash()` now uses the ThumbHash decoder in `@delightstack/utilities`, so the `thumbhash` package is no longer a dependency of the package (the container still uses its own copy to make the hashes).

### Patch Changes

- Updated dependencies [fb1bed3]
- Updated dependencies [fb1bed3]
- Updated dependencies [e1c7472]
- Updated dependencies [fa294d9]
- Updated dependencies [fa294d9]
- Updated dependencies [fa294d9]
  - @delightstack/database@4.0.0
  - @delightstack/utilities@2.0.0

## 1.3.0

### Minor Changes

- c08d0d2: `imageProcessing()` works on three pictures at once instead of one, each on a container instance of its own. `concurrency` changes the number; keep it at or below the container's `max_instances`. All databases of an app share the same instances. An instance that can't start doesn't cost its picture a try, and files too large to hold in memory together take turns.

  An alarm that runs while another upload is still being stored leaves that upload alone. It used to find no file and delete the new record. Pictures that an interrupted alarm left at `processing` are picked up again without waiting for the next upload.

- c08d0d2: Every variant comes out in the format it asks for.

  - **SVG:** all variants are drawn from the sanitized SVG at the size asked for, next to the `original`. Only the `original` was made before. The container has a font now, so text in an SVG or a watermark is no longer drawn as empty boxes.
  - **Animations:** a `jpeg`, `png` or `avif` variant is a still of the first frame in that format. All of them were animated WebP before, whatever they asked for. **If your variants are AVIF and you want animations to keep moving, use `format: 'webp'`.** Without `variants`, the defaults still become animated WebP for an animated upload.
  - **JPEG:** `background` on a variant sets the color behind see-through parts, as any CSS color. JPEG has no transparency; without `background` they are white, as before.

### Patch Changes

- c08d0d2: A picture that can't be processed because of the file itself fails on the first attempt: `CORRUPTED_FILE`, `UNSUPPORTED_FORMAT`, `DIMENSIONS_TOO_LARGE`, `TOO_MANY_FRAMES` and `SVG_MALICIOUS` join `FILE_TOO_LARGE`. They were tried five times. A file that is cut off halfway is now `CORRUPTED_FILE`, and one the container has no decoder for (HEIC from an iPhone, PDF, camera RAW) is `UNSUPPORTED_FORMAT`; both were `INTERNAL_ERROR`. An `INTERNAL_ERROR` is written to the server log.

  `ImageRecord` has `error_code`.

- 0475738: The routes of the database, auth, billing and image handles no longer send the text of a server failure to the browser. From status 500 up the answer is "Something went wrong on our side. Try again in a moment." with the status and code, and the error itself goes to the server log with the package's name in front. Below 500 the message and code are the ones that were thrown.

  A request body that isn't valid JSON is a 400 (`invalid_json`, "The request couldn't be read.") in the auth, billing and database routes. In auth it was a 500.

  `@delightstack/utilities` exports what they use: `publicError(error, context)` for the answer and the log, `readJson(request)` for the body, and `SERVER_ERROR_MESSAGE`.

- Updated dependencies [91e6bbe]
- Updated dependencies [0475738]
- Updated dependencies [188db20]
  - @delightstack/utilities@1.7.0
  - @delightstack/database@3.3.0

## 1.2.8

### Patch Changes

- 2d3fc7d: Depend on other delightstack packages by caret range instead of an exact version, so an app gets one copy of each (one `DelightError` class, so `instanceof` checks work across packages).
- Updated dependencies [2d3fc7d]
- Updated dependencies [a3b6364]
- Updated dependencies [282b3ef]
- Updated dependencies [22e5232]
  - @delightstack/database@3.2.4
  - @delightstack/utilities@1.5.0

## 1.2.7

### Patch Changes

- Updated dependencies [de45a71]
  - @delightstack/database@3.2.3

## 1.2.6

### Patch Changes

- 446c199: The built-in "Image not found" placeholder is a translucent gray instead of a light `#f0f0f0` box, so it no longer shows as a bright slab on dark pages.

## 1.2.5

### Patch Changes

- e6703af: Processing no longer waits behind another subsystem's alarm. `scheduleAlarm` only armed the alarm when none was set for later, so a host's daily retention sweep (one shared slot) held every upload until it fired, and a re-arm inside a running alarm could be skipped and cleared. It now sets the alarm to now unconditionally, as `DatabaseServer`'s rebuild alarm does.

## 1.2.4

### Patch Changes

- Updated dependencies [1059254]
  - @delightstack/database@3.2.2

## 1.2.3

### Patch Changes

- Updated dependencies [6bfd061]
  - @delightstack/utilities@1.4.1
  - @delightstack/database@3.2.1

## 1.2.2

### Patch Changes

- 26e5d87: `createImageHandle` passes R2 a plain conditional instead of the request's `Headers`. A `Headers` object can't cross the platform proxy that serves R2 in `vite dev` and prerendering, so since 1.2.0 every image there failed with "Cannot stringify arbitrary non-POJOs". Production Workers were unaffected.

## 1.2.1

### Patch Changes

- Updated dependencies [75efc13]
- Updated dependencies [33eed4a]
  - @delightstack/database@3.2.0

## 1.2.0

### Minor Changes

- 3ea42c5: images: an upload is never served as an image or inline before it has been processed. `upload()` stores the raw file at `{prefix}-raw/{id}` as `application/octet-stream`, outside the `{prefix}/{id}/{variant}` tree `createImageHandle()` serves (with a nested upload prefix, `images/avatars-raw/{id}` falls under a handle serving `images` and can be fetched there, but only as an `application/octet-stream` attachment with `nosniff`); processing reads it from there, and it is deleted once processing succeeds or fails because of the file itself; uploads still pending at the old `{prefix}/{id}/original` key are read from there. With `keep_original` on and `compress_original` off, the kept original is the uploaded file typed by the format detected from its bytes. `retry()` resets the retry count and throws `FILE_NOT_FOUND` when the upload is gone. `createImageHandle()` serves only `image/jpeg`, `png`, `webp`, `avif`, `gif` and `svg+xml` objects inline; any other stored type (an original kept as HEIC/TIFF/RAW, or one an older version stored as `application/octet-stream`) is sent as an `application/octet-stream` attachment with `nosniff`, never under its stored type. It sends `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox` with every SVG, uses one conditional R2 `get` for ETag/304 (412 on a failed `If-Match`), and sends `Content-Disposition` with an ASCII `filename` plus a UTF-8 `filename*`. The SVG sanitizer removes script-capable elements, event handlers, hrefs, `<use>` and `<style>` under any namespace prefix and in any case, and handler names spelled with character references. It repeats removal until the output stops changing, so removed fragments cannot reassemble into markup, then refuses with `SVG_MALICIOUS` anything dangerous that is left; it refuses `<!ENTITY` declarations and DOCTYPEs with an internal subset, drops a plain DOCTYPE, and keeps `xmlns:on…` namespace declarations. It also removes comments and `<meta>` elements under any prefix. Its final check ignores the payload of a quoted `data:` attribute value (the media type is still checked) and reads a `>` inside a quoted value as part of the value, so embedded rasters whose base64 happens to contain `/on…=` and attributes such as `values="1>2"` are no longer refused. New `strip_original_metadata` option (default `true`): the re-encoded `original` drops EXIF/GPS/XMP, keeping its ICC profile and orientation; `false` restores the old behaviour. PDF variants now get their configured watermark. A raw upload is deleted only after the image record is updated, so a failed update no longer leaves variants orphaned. Uploads and stored objects over 100 MB fail with `FILE_TOO_LARGE` before any bytes are read. Avatar uploads get the avatar preset (no original, one thumbnail) unless the upload itself sets those options. Errors carry a readable message, with the details in `detail`.

  ai: `createAiHandle()` builds completion options from `messages`, `model`, `max_tokens`, `temperature`, `top_p` and `response_format` only; `user_id` comes from the session (`getUserId`, default `locals.session.uid`), and `tools`/`metadata` are accepted only with the new `allow_client_tools` option. A client-sent `system` is ignored unless the new `allow_client_system` option is set; it then counts toward `max_message_chars`. Requests are limited to 200 messages and 200,000 characters of content (`max_messages`, `max_message_chars`), and `/embed` runs `validateModel` and is limited to 100 inputs and 200,000 characters (`max_embed_inputs`, `max_embed_chars`). Streams record the user who started them: `resumeStream()`/`cancelStream()` take that user's ID and refuse anyone else with 403, and `createAiMessageHandler()` handlers must now be called with the session (`aiMessageHandler(msg, session)`). Cancelling a stream aborts the provider request and stops relaying chunks at once. Workers AI completions report real usage, `finish_reason` and tool calls. `ChatStream` no longer drops chunks that arrive before its `stream_id` is known. The embedding alarm embeds a run's records in one call, falling back to one call per record when that call fails so only the failing record is charged a retry, and no longer stores a vector for text that changed while it was being embedded. Errors thrown by the schema helpers and the embedding processor are `DelightError`s.

### Patch Changes

- 6e97deb: utilities: `createDevRpcHandler(request, bindings, env)` now takes the worker env as a third argument and answers 404 unless `env.DEV` is `true` or `'true'`; pass `env` and set `DEV=true` in `.dev.vars` to keep the local RPC bridge working. `DelightError` no longer imports zod: it recognises Zod errors by shape, and `parseSchema` accepts any schema with a `parse` method (zod is no longer a dependency). `generateID` and `generateTimestampID` use `crypto.getRandomValues` with unbiased selection (falling back to `Math.random` only where the platform refuses it, such as a Cloudflare Worker's module scope), and timestamp IDs never sort before an earlier ID from the same process. The `tooltip` attachment now shows on keyboard focus (`:focus-visible`, including focus inside a wrapper host), hides on blur and Escape, describes its host with `aria-describedby` only while showing (on the single control inside a role-less wrapper), and names only an unnamed button or link with `aria-label`, so a labelled input keeps its label. `mutationObserver` observes children, attributes and text by default (it threw before), accepts `options`, and debounces for real. Also fixed: `hexToRgb` for `#rgb`/`#rgba`/`#rrggbbaa`, the OKLCH to RGB round trip, `parseUrl` keeping an explicit `http://`, `encodeWebsafeBase64` with non-Latin-1 text (now UTF-8; `decodeWebsafeBase64` falls back to one character per byte for data that isn't valid UTF-8, so binary and older Latin-1 values still decode), `ripple` on the Space key, `fitText` re-arming its observers, `truncateText` working on text instead of HTML, `onDragDropFile` calling `onDrag(true)` when the target changes, reading folders past 100 entries, and drawing its indicator with existing tokens.

  styles: `global.css` no longer references the undefined `--link` variable.

  components, presence: `.svelte` subpath exports now carry a `types` condition; components no longer lists a nonexistent `src/lib` in `files`.

  images: drop the unused `zod` dependency.

- Updated dependencies [2b90ee4]
- Updated dependencies [09b2127]
- Updated dependencies [6e97deb]
  - @delightstack/database@3.1.0
  - @delightstack/utilities@1.4.0

## 1.1.18

### Patch Changes

- Updated dependencies [9c89d53]
  - @delightstack/utilities@1.3.3
  - @delightstack/database@3.0.5

## 1.1.17

### Patch Changes

- Updated dependencies [0964acc]
  - @delightstack/utilities@1.3.2
  - @delightstack/database@3.0.4

## 1.1.16

### Patch Changes

- Updated dependencies [8a84565]
  - @delightstack/utilities@1.3.1
  - @delightstack/database@3.0.3

## 1.1.15

### Patch Changes

- Updated dependencies [3112675]
  - @delightstack/utilities@1.3.0
  - @delightstack/database@3.0.2

## 1.1.14

### Patch Changes

- Updated dependencies [0bd4e50]
  - @delightstack/database@3.0.1

## 1.1.13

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

- 15af24e: `date_taken` is now guaranteed canonical UTC ISO 8601, or null — never a passthrough of the EXIF spelling. `DateTimeOriginal` is a zoneless wall clock; when `OffsetTimeOriginal` names its real zone (`±HH:MM` per EXIF 2.31, or `Z`), the stored instant is corrected by it, and an unreadable or impossible offset is treated as absent rather than guessed at. Consumers compare the stored string lexicographically against UTC boundaries, so an unnormalized value silently misordered and misfiltered. Existing deployments: already-processed records keep the value the old extraction wrote (the wall clock stamped as UTC, offset ignored) — reprocess if offset-correct capture times matter to you.
- 15af24e: Fix `keep_original` never crossing the container boundary. Mode 1 (`imageProcessing`), Mode 2 (`processImage`) and the `ImageProcessorContainer.process()` RPC wrapper all dropped the flag, so the container fell back to its own default (`true`) and — with `compress_original` also defaulting `true` — emitted a compressed `original` variant through the one encode path that preserves metadata (`keepMetadata()`, EXIF and GPS included). For a `keep_original: false` caller that variant was then written to R2, _kept_ by the post-processing cleanup (an output variant claimed the `original` name — the SVG guard), and listed in the record: a metadata-carrying, servable file the caller had asked to discard. The flag now passes through at every hop; `tests/exif.test.ts` pins the capture-then-strip contract against the real pipeline. Existing deployments: this fix only changes what happens from now on — any already-stored fabricated `original` (a `keep_original: false` record whose variant list names `original` for a non-SVG) stays in R2 and on the record until you delete or reprocess it.
- 15af24e: Fix `keep_original: false` deleting an SVG's only variant. The SVG pipeline emits its sanitized output as a variant named `original` (SVGs get no resized variants), and the post-processing cleanup deleted the R2 key of the raw upload — the same key — leaving the record's variant list pointing at nothing. The cleanup now skips the delete when an output variant claimed the `original` name.
- 15af24e: Close four holes in the SVG sanitizer, and extract it for unit testing. External `href`/`xlink:href` stripping was a blocklist of quoted `http(s)://` values, so protocol-relative (`//evil`), unquoted, and other-scheme references sailed through — it is now an allowlist (keep `#fragment` and inline `data:image/…`, remove everything else, `<use>` matched per element). CSS can fetch too: `url()` in `style` attributes and `<style>` blocks is neutralized unless the target is a `#fragment`, and `@import` is removed. The `DANGEROUS_URLS` guard's alternation put its colon after the whole group, so `data:text/html,<…>` (comma, the form data URLs actually take) never matched — the colon now binds per branch. The sanitizer lives in `container/src/svg-sanitize.ts` (no sharp import) with a reference test suite in `tests/svg-sanitize.test.ts`.
- Updated dependencies [8fbf08d]
- Updated dependencies [8fbf08d]
- Updated dependencies [d1eeda8]
- Updated dependencies [8d69525]
  - @delightstack/database@3.0.0
  - @delightstack/utilities@1.2.2

## 1.1.12

### Patch Changes

- Updated dependencies [74b702f]
  - @delightstack/database@2.6.0

## 1.1.11

### Patch Changes

- Updated dependencies [2721e99]
  - @delightstack/utilities@1.2.1
  - @delightstack/database@2.5.1

## 1.1.10

### Patch Changes

- Updated dependencies [51e8b8e]
  - @delightstack/database@2.5.0

## 1.1.9

### Patch Changes

- Updated dependencies [e77bd9d]
  - @delightstack/database@2.4.0

## 1.1.8

### Patch Changes

- Updated dependencies [1987750]
- Updated dependencies [03ae5c9]
- Updated dependencies [a3e0a38]
  - @delightstack/database@2.3.0
  - @delightstack/utilities@1.2.0

## 1.1.7

### Patch Changes

- Updated dependencies [538b8e7]
  - @delightstack/database@2.2.5

## 1.1.6

### Patch Changes

- Updated dependencies [5ba5968]
- Updated dependencies [1c7c095]
  - @delightstack/database@2.2.4

## 1.1.5

### Patch Changes

- Updated dependencies [fe9d902]
  - @delightstack/database@2.2.3

## 1.1.4

### Patch Changes

- Updated dependencies [b0708c9]
  - @delightstack/database@2.2.2

## 1.1.3

### Patch Changes

- Updated dependencies [a4de607]
  - @delightstack/database@2.2.1

## 1.1.2

### Patch Changes

- Updated dependencies [7b6f516]
- Updated dependencies [f23eed0]
- Updated dependencies [c46dd5f]
  - @delightstack/database@2.2.0

## 1.1.1

### Patch Changes

- Updated dependencies [738c56e]
  - @delightstack/database@2.1.0

## 1.1.0

### Minor Changes

- d86752e: v2 simplification: one reactive handle API, zod removed, and a much smaller surface.

  **Client — three reactive handles replace five overlapping read APIs.** `db.get(type, id)` returns a cached reactive `EntityHandle` (`.value`, `.status`, `await .load()`), `db.entity(type, id)` stays the editing wrapper (now with `.load()` returning the entity and a `status` getter), and `db.list(type, query)` returns a reactive `ListHandle` — the merger of the old `db.list` and `db.watch` — with live `results`/`docs`/`count`/`has_more`/`mode`, a live `query`, `loadMore()`, and one-shot `await .load()` that also works on SSR. Removed: `db.watch` (`DatabaseWatch`), `db.read` (`EntityReader`), `EntityState.from`, `markHydrated`, the worker RPCs `getSearchMode`/`isSynced` (every result now carries `mode: 'client' | 'server'` — the live routing decision, per result), and `SearchResult.elapsed`. `WatchStatus` is renamed `HandleStatus`. The old `$derived(await db.get(id))` pattern becomes `db.get(id).value` or `$derived(await db.get(id).load())`.

  **Schema — zod is gone.** Validation is in-house and dependency-free; `parse()` behavior is unchanged except failures now throw `DelightError` (status 400, `issues` attached) and format checks compose with `min`/`max` (zod silently dropped a `min` when a format replaced the base schema). The zod-passthrough builder methods (`endsWith`, `transform`, `refine`, `gte`/`lte`, `prefault`, `multipleOf`, …) are deleted — `.check(fn)` is the custom-validation escape hatch and `.step(n)` sets the form step. `table()` now takes 2 generic parameters instead of 12, `Database.Table` is the one table type (`Database.AnyTable` remains as a deprecated alias), and `config.table_definition` is a plain `Record<string, string>`.

  **Server.** `createDatabaseHandle` supports only the `tables` + `hooks` mode (`tables` is required); `defineRoute` and the `routes` array are removed, and the sync endpoint is POST-only. `DatabaseSyncRequest` drops the top-level `start_updated_at`/`end_updated_at`/`limit` — ranges and limits are per-entity in the `entity` map (still one request for any number of entity types; `config_version` is now optional). The batch array overload of `DatabaseServer.get()` is removed, as are the never-read `event.user_id` fields on transaction operations. `SqlServer` moved into `@delightstack/auth` (it was auth-private in practice); `@delightstack/database` keeps `prepareSql`/`SqlTaggedTemplate`.

  **Websocket.** `EntityChangedMessage.user_id` is removed and `entityChanged` is now `(action, entity_type, id, data?, sparse?)` — the `user_id` slot was never populated.

  Internals: the search subsystem's three engines now share `core/pipeline.ts`/`core/dictionary.ts`/`core/schema_fields.ts` (golden vectors unchanged — behavior is frozen), and roughly 5,600 net lines were deleted across the packages.

  **DX round (same release).**

  - **Root entry is schema + types only.** `@delightstack/database` no longer re-exports `/server` — import `createDatabaseHandle` from `@delightstack/database/server`. The unused `./schema` export is removed. A schema-only import can no longer drag the SvelteKit handler into a worker/client bundle.
  - **`prepareSql`/`SqlTaggedTemplate`/`SqlPreparedQuery`/`SqlQueryFn` moved to `@delightstack/utilities`** (re-exported from `@delightstack/database/server` for compatibility). `@delightstack/auth` now depends only on utilities — not on the database package.
  - New **`DatabaseStub<Config>`** type: the async RPC projection of `DatabaseServer`, so a Durable Object stub can be cast once at the boundary (`event.locals.db`) and stay fully typed everywhere — no more hand-written `unknown`-typed RPC interfaces in `app.d.ts`.
  - New **alarm registry**: `DatabaseServer.registerAlarm(name, fn)` + a base `alarm()` that runs every registered handler with per-handler error isolation. `imageProcessing()` and `aiProcessing()` self-register, so subclasses no longer hand-write an `alarm()` fan-out. New `DatabaseServer.instanceName(ctx)` (static) and `this.instance_name` recover the `idFromName()` key without casting `ctx.id`.
  - **Typed database ↔ websocket contract.** `DatabaseBroadcast`, `DatabaseClientHooks`, and `DatabaseEntityChange` are exported from the database root; `WebsocketServer` `implements DatabaseBroadcast` and `WebsocketClient.databaseHooks()` returns `Required<DatabaseClientHooks>` (websocket gains a type-only dependency on database; `EntityChangeEvent` is now an alias of `DatabaseEntityChange`). Drift between the packages is now a compile error.
  - **`foreignKey` accepts the referenced table object** (`table: organizationTable`) as well as its name string — a typo'd reference becomes a compile error.
  - `@delightstack/ai`: the `ws` option is now the minimal `AiBroadcastChannel` (`broadcast()` only), satisfied by a `WebsocketServer` DO stub directly — no more `as unknown as WebsocketServer` at the call site. The AI tables also stop declaring `created_at`/`updated_at` (auto-managed epoch-ms numbers in v2; the old datetime-string declarations threw at table-definition time).

  **Follow-up round (same release).** `ListHandle.results`/`docs` renamed to `hits`/`items` (`SearchResult.docs` → `items`; hit objects keep `{ id, score, document }`). `createDatabaseHandle`'s `sync` option now defaults to `true`. `and`/`or`/`not`/`$derived` are reserved field names (compile-time + runtime errors — they collide with the where-clause grammar and the internal derived-values store). `sparse: false` routes client queries to the server automatically, and `source: 'client'` combined with it is an error like `vector`. Validation gained a coercion stage shared by `parse()` and the form standard schema (previously the form path was strict where `table.parse` was liberal): `Date` → epoch ms for `number()` fields (including `created_at`/`updated_at`) or ISO text for `.date()`/`.time()`/`.datetime()` fields, `URL` → `.href` for `.url()` fields, whole numeric strings → numbers, `'true'`/`'on'`/`'false'`-style tokens → booleans, typed arrays → plain `vector()` arrays, and `{ latitude, longitude }` → `{ lat, lon }` geopoints — ambiguous conversions (JSON strings, ISO text into plain number fields) are deliberately not attempted, and unformatted string fields still reject `Date`s. Several builder methods returned as in-house implementations: `startsWith`/`endsWith`/`includes`, the transforms `trim`/`toLowerCase`/`toUpperCase`/`normalize` (run before validators, in declaration order), and exclusive bounds `gt`/`lt`; `.step(n)` now validates divisibility (decimal-safe) in addition to setting the form step attribute. New `db.signOut()` wipes all locally persisted data (IndexedDB entity cache, sync cursors, and search index) with freeze-then-wipe semantics — no UI repaints between the call and the app's navigation — `init()` after sign-out restores a working client. `DatabaseClient`'s lifecycle booleans are consolidated into **`db.status`** (`'idle' | 'initializing' | 'ready' | 'signed_out'`) — `initialized`, `hydrated`, and `signed_out` are removed (`hydrated` is now internal); the `syncing`/`synced` booleans remain.

### Patch Changes

- Updated dependencies [d1b53f6]
- Updated dependencies [6ff9e97]
- Updated dependencies [433c6a4]
- Updated dependencies [b53372b]
- Updated dependencies [d86752e]
  - @delightstack/database@2.0.0
  - @delightstack/utilities@1.1.0

## 1.0.5

### Patch Changes

- Updated dependencies [2562f06]
  - @delightstack/database@1.1.0

## 1.0.4

### Patch Changes

- Updated dependencies [2336fca]
  - @delightstack/database@1.0.4

## 1.0.3

### Patch Changes

- Updated dependencies [ed3a41e]
  - @delightstack/database@1.0.3

## 1.0.2

### Patch Changes

- Updated dependencies [3450337]
  - @delightstack/database@1.0.2

## 1.0.1

### Patch Changes

- 0c92f48: Type-level fixes so consumer apps typecheck cleanly: the database schema's `Table` constraint no longer degenerates into an impossible `table_definition` union when a field generator's shape is `any`, and `StringFieldInputType` now matches the runtime (`tel` / `datetime-local` instead of `phone` / `datetime`); stripe's `PlanDefinition.entitlements` accepts `readonly string[]`; the images and ai request handles and utilities' `createDevHandle` are now generic over the event so they compose with SvelteKit's `Handle` without casts; the editor package no longer emits an `Editor` component export shadowed by the `Editor` class type (which made the component import type-only for consumers).
- Updated dependencies [4652846]
- Updated dependencies [16f9b7f]
- Updated dependencies [0c92f48]
  - @delightstack/database@1.0.1
  - @delightstack/utilities@1.0.1

## 1.0.0

### Major Changes

- 8420739: First stable release (1.0.0). The DelightStack packages now version together at a coordinated, stable 1.0. This bump declares the public API of each package stable; individual packages may not have changed since their previous release.

### Patch Changes

- Updated dependencies [8420739]
  - @delightstack/database@1.0.0
  - @delightstack/utilities@1.0.0
