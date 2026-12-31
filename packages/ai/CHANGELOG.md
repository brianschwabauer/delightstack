# @delightstack/ai

## 2.0.1

### Patch Changes

- 9e06ebd: Published straight from the repository's release workflow with npm trusted publishing, without a stored token.
- Updated dependencies [bf652ef]
- Updated dependencies [9e06ebd]
  - @delightstack/database@4.0.1
  - @delightstack/utilities@2.0.1
  - @delightstack/websocket@3.0.1

## 2.0.0

### Major Changes

- 15b8687: `createAiHandle()` now requires `models`, the list of chat models a client may request, and throws when it is missing or empty. A completion or stream request for any other model answers 400; `validateModel` still runs after the list. Add `models: [...]` to your `createAiHandle()` call.

  `createAiHandle()` takes an optional `rateLimit({ event, user_id, model })` hook, called before every provider call (complete, stream, embed). Throw a `DelightError`, such as `DelightError.rateLimit(...)`, to refuse the request; it becomes the response.

  With `allow_client_system` off (the default), a client message with `role: 'system'` now answers 400 instead of reaching the model.

  Stream resume now works when the `AiServer` lives in the database Durable Object: the client posts `{ stream_id, last_offset }` to the new `POST /api/ai/resume` route instead of sending `ai:stream:resume` over the WebSocket. The `AiStreamResumeMessage` type is gone; remove any WebSocket resume wiring from your app.

  Provider failures no longer pass the provider's status and body to the browser. A provider 429 becomes `RATE_LIMITED` (429), a 404 becomes `MODEL_NOT_FOUND` (404), and anything else becomes `PROVIDER_ERROR` (502), each with a fixed message, on both the HTTP and streaming paths. The provider's status and body are logged on the server with `console.error`.

  `@delightstack/websocket` is now an optional peer dependency, since the package only imports its types.

  Every `ai:stream:chunk` now carries `offset`, where its `delta` starts in the stream's text, and `ChatStream` places chunks by it. Overlapping text is added once, and a chunk that arrives after a gap is held while the client asks `/api/ai/resume` for the missing text, so a reconnect can no longer leave a hole in the reply. No chunk carries `accumulated` any more: a resume reply is a chunk from `last_offset`, and the last chunk of a stream has only its `delta`. If your app reads `ai:stream:chunk` messages itself, place them by `offset` instead of appending each `delta`.

  `createAiHandle()` takes `embedding_models`, the embedding models a client may request, defaulting to `['@cf/baai/bge-base-en-v1.5']`. An embed request for any other model answers 400 before `validateModel` runs. If your app embeds with another model from the browser, list it in `embedding_models`.

  A failed external embedding call now maps like a failed completion: `RATE_LIMITED` (429), `MODEL_NOT_FOUND` (404) or `PROVIDER_ERROR` (502) with a fixed message, instead of `EMBEDDING_FAILED` with the provider's status and body. The provider's reply is logged on the server.

  An error thrown by a Workers AI model (`@cf/`) no longer reaches the browser with its own text. It is logged with `console.error` and becomes `PROVIDER_ERROR` for a failed completion or embedding (in the `/api/ai/complete` response too) and `STREAM_INTERRUPTED` for a stream that fails partway. A `DelightError` such as a validation error, an abort or a rate limit still passes through unchanged.

  `createAiMessageHandler()` and the `AiStreamCancelMessage`, `AiMessageHandlerResult` and `AiMessageSession` types are removed. Resume and cancel both go over HTTP, so the WebSocket server needs no AI wiring; delete the `aiMessageHandler` call from your WebSocket server's `onMessage`.

  The `CONTEXT_TOO_LONG` and `CONTENT_FILTERED` error codes are removed from `AiErrorCode`, since nothing produced them.

  Embedding jobs now arm the Durable Object's alarm through the database's `armAlarm()`, the same path the database and `imageProcessing()` use, so they can no longer push back or overwrite the database's own alarm work, and they arm again after workerd abandons an alarm. `aiProcessing()` and `aiEmbeddings()` no longer take a `storage` option: remove `storage: ctx.storage` from the call. `aiProcessing()` now sets up embeddings whenever `fields` is given. Don't override `alarm()` to call `processAlarm()`: `aiProcessing()` registers it with the database, and a subclass that does override `alarm()` must call `super.alarm()`. With `aiEmbeddings()` on its own, register it with `db.registerAlarm('embeddings', () => embeddings.processAlarm())`.

  `aiProcessing()` and `aiEmbeddings()` now type their `db` parameter as `DatabaseServer<Record<string, Database.Table>>` instead of `DatabaseServer<any>`; any `DatabaseServer` subclass still fits, so nothing changes in your app.

### Patch Changes

- Updated dependencies [fb1bed3]
- Updated dependencies [fb1bed3]
- Updated dependencies [e1c7472]
- Updated dependencies [f227918]
- Updated dependencies [fa294d9]
- Updated dependencies [fa294d9]
- Updated dependencies [fa294d9]
  - @delightstack/database@4.0.0
  - @delightstack/utilities@2.0.0
  - @delightstack/websocket@3.0.0

## 1.3.0

### Minor Changes

- 7e7aebf: - A stream started for a user (`user_id`, which the handle always sets) goes to that user's websocket connections only. Before, every chunk went to the whole room, so anyone else in the org could read the reply. The `ws` channel now needs `sendToUser` as well as `broadcast`; `WebsocketServer` from `@delightstack/websocket` has both. A stream with no `user_id` still goes to the whole room.

### Patch Changes

- 2d3fc7d: Depend on other delightstack packages by caret range instead of an exact version, so an app gets one copy of each (one `DelightError` class, so `instanceof` checks work across packages).
- Updated dependencies [2d3fc7d]
- Updated dependencies [a3b6364]
- Updated dependencies [282b3ef]
- Updated dependencies [22e5232]
- Updated dependencies [7e7aebf]
  - @delightstack/database@3.2.4
  - @delightstack/websocket@2.5.0
  - @delightstack/utilities@1.5.0

## 1.2.4

### Patch Changes

- Updated dependencies [de45a71]
  - @delightstack/database@3.2.3
  - @delightstack/websocket@2.4.3

## 1.2.3

### Patch Changes

- Updated dependencies [1059254]
  - @delightstack/database@3.2.2
  - @delightstack/websocket@2.4.2

## 1.2.2

### Patch Changes

- Updated dependencies [6bfd061]
  - @delightstack/utilities@1.4.1
  - @delightstack/database@3.2.1
  - @delightstack/websocket@2.4.1

## 1.2.1

### Patch Changes

- Updated dependencies [75efc13]
- Updated dependencies [33eed4a]
- Updated dependencies [ab7acba]
  - @delightstack/database@3.2.0
  - @delightstack/websocket@2.4.0

## 1.2.0

### Minor Changes

- 3ea42c5: images: an upload is never served as an image or inline before it has been processed. `upload()` stores the raw file at `{prefix}-raw/{id}` as `application/octet-stream`, outside the `{prefix}/{id}/{variant}` tree `createImageHandle()` serves (with a nested upload prefix, `images/avatars-raw/{id}` falls under a handle serving `images` and can be fetched there, but only as an `application/octet-stream` attachment with `nosniff`); processing reads it from there, and it is deleted once processing succeeds or fails because of the file itself; uploads still pending at the old `{prefix}/{id}/original` key are read from there. With `keep_original` on and `compress_original` off, the kept original is the uploaded file typed by the format detected from its bytes. `retry()` resets the retry count and throws `FILE_NOT_FOUND` when the upload is gone. `createImageHandle()` serves only `image/jpeg`, `png`, `webp`, `avif`, `gif` and `svg+xml` objects inline; any other stored type (an original kept as HEIC/TIFF/RAW, or one an older version stored as `application/octet-stream`) is sent as an `application/octet-stream` attachment with `nosniff`, never under its stored type. It sends `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox` with every SVG, uses one conditional R2 `get` for ETag/304 (412 on a failed `If-Match`), and sends `Content-Disposition` with an ASCII `filename` plus a UTF-8 `filename*`. The SVG sanitizer removes script-capable elements, event handlers, hrefs, `<use>` and `<style>` under any namespace prefix and in any case, and handler names spelled with character references. It repeats removal until the output stops changing, so removed fragments cannot reassemble into markup, then refuses with `SVG_MALICIOUS` anything dangerous that is left; it refuses `<!ENTITY` declarations and DOCTYPEs with an internal subset, drops a plain DOCTYPE, and keeps `xmlns:on…` namespace declarations. It also removes comments and `<meta>` elements under any prefix. Its final check ignores the payload of a quoted `data:` attribute value (the media type is still checked) and reads a `>` inside a quoted value as part of the value, so embedded rasters whose base64 happens to contain `/on…=` and attributes such as `values="1>2"` are no longer refused. New `strip_original_metadata` option (default `true`): the re-encoded `original` drops EXIF/GPS/XMP, keeping its ICC profile and orientation; `false` restores the old behaviour. PDF variants now get their configured watermark. A raw upload is deleted only after the image record is updated, so a failed update no longer leaves variants orphaned. Uploads and stored objects over 100 MB fail with `FILE_TOO_LARGE` before any bytes are read. Avatar uploads get the avatar preset (no original, one thumbnail) unless the upload itself sets those options. Errors carry a readable message, with the details in `detail`.

  ai: `createAiHandle()` builds completion options from `messages`, `model`, `max_tokens`, `temperature`, `top_p` and `response_format` only; `user_id` comes from the session (`getUserId`, default `locals.session.uid`), and `tools`/`metadata` are accepted only with the new `allow_client_tools` option. A client-sent `system` is ignored unless the new `allow_client_system` option is set; it then counts toward `max_message_chars`. Requests are limited to 200 messages and 200,000 characters of content (`max_messages`, `max_message_chars`), and `/embed` runs `validateModel` and is limited to 100 inputs and 200,000 characters (`max_embed_inputs`, `max_embed_chars`). Streams record the user who started them: `resumeStream()`/`cancelStream()` take that user's ID and refuse anyone else with 403, and `createAiMessageHandler()` handlers must now be called with the session (`aiMessageHandler(msg, session)`). Cancelling a stream aborts the provider request and stops relaying chunks at once. Workers AI completions report real usage, `finish_reason` and tool calls. `ChatStream` no longer drops chunks that arrive before its `stream_id` is known. The embedding alarm embeds a run's records in one call, falling back to one call per record when that call fails so only the failing record is charged a retry, and no longer stores a vector for text that changed while it was being embedded. Errors thrown by the schema helpers and the embedding processor are `DelightError`s.

### Patch Changes

- Updated dependencies [2b90ee4]
- Updated dependencies [09b2127]
- Updated dependencies [6e97deb]
  - @delightstack/database@3.1.0
  - @delightstack/websocket@2.3.0
  - @delightstack/utilities@1.4.0

## 1.1.18

### Patch Changes

- Updated dependencies [9c89d53]
  - @delightstack/utilities@1.3.3
  - @delightstack/database@3.0.5
  - @delightstack/websocket@2.2.6

## 1.1.17

### Patch Changes

- Updated dependencies [0964acc]
  - @delightstack/utilities@1.3.2
  - @delightstack/database@3.0.4
  - @delightstack/websocket@2.2.5

## 1.1.16

### Patch Changes

- Updated dependencies [8a84565]
  - @delightstack/utilities@1.3.1
  - @delightstack/database@3.0.3
  - @delightstack/websocket@2.2.4

## 1.1.15

### Patch Changes

- Updated dependencies [3112675]
  - @delightstack/utilities@1.3.0
  - @delightstack/database@3.0.2
  - @delightstack/websocket@2.2.3

## 1.1.14

### Patch Changes

- Updated dependencies [0bd4e50]
  - @delightstack/database@3.0.1
  - @delightstack/websocket@2.2.2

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

- Updated dependencies [8fbf08d]
- Updated dependencies [8fbf08d]
- Updated dependencies [d1eeda8]
- Updated dependencies [8d69525]
  - @delightstack/database@3.0.0
  - @delightstack/utilities@1.2.2
  - @delightstack/websocket@2.2.1

## 1.1.12

### Patch Changes

- Updated dependencies [74b702f]
- Updated dependencies [a20831d]
  - @delightstack/database@2.6.0
  - @delightstack/websocket@2.2.0

## 1.1.11

### Patch Changes

- Updated dependencies [2721e99]
  - @delightstack/utilities@1.2.1
  - @delightstack/database@2.5.1
  - @delightstack/websocket@2.1.9

## 1.1.10

### Patch Changes

- Updated dependencies [51e8b8e]
  - @delightstack/database@2.5.0
  - @delightstack/websocket@2.1.8

## 1.1.9

### Patch Changes

- Updated dependencies [e77bd9d]
  - @delightstack/database@2.4.0
  - @delightstack/websocket@2.1.7

## 1.1.8

### Patch Changes

- Updated dependencies [1987750]
- Updated dependencies [03ae5c9]
- Updated dependencies [a3e0a38]
  - @delightstack/database@2.3.0
  - @delightstack/utilities@1.2.0
  - @delightstack/websocket@2.1.6

## 1.1.7

### Patch Changes

- Updated dependencies [538b8e7]
  - @delightstack/database@2.2.5
  - @delightstack/websocket@2.1.5

## 1.1.6

### Patch Changes

- Updated dependencies [5ba5968]
- Updated dependencies [1c7c095]
  - @delightstack/database@2.2.4
  - @delightstack/websocket@2.1.4

## 1.1.5

### Patch Changes

- Updated dependencies [fe9d902]
  - @delightstack/database@2.2.3
  - @delightstack/websocket@2.1.3

## 1.1.4

### Patch Changes

- Updated dependencies [b0708c9]
  - @delightstack/database@2.2.2
  - @delightstack/websocket@2.1.2

## 1.1.3

### Patch Changes

- Updated dependencies [a4de607]
  - @delightstack/database@2.2.1
  - @delightstack/websocket@2.1.1

## 1.1.2

### Patch Changes

- Updated dependencies [7b6f516]
- Updated dependencies [f23eed0]
- Updated dependencies [f23eed0]
- Updated dependencies [c46dd5f]
  - @delightstack/database@2.2.0
  - @delightstack/websocket@2.1.0

## 1.1.1

### Patch Changes

- Updated dependencies [738c56e]
  - @delightstack/database@2.1.0
  - @delightstack/websocket@2.0.1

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
  - @delightstack/websocket@2.0.0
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
  - @delightstack/websocket@1.0.2
  - @delightstack/utilities@1.0.1

## 1.0.0

### Major Changes

- 8420739: First stable release (1.0.0). The DelightStack packages now version together at a coordinated, stable 1.0. This bump declares the public API of each package stable; individual packages may not have changed since their previous release.

### Patch Changes

- Updated dependencies [8420739]
  - @delightstack/database@1.0.0
  - @delightstack/utilities@1.0.0
  - @delightstack/websocket@1.0.0
