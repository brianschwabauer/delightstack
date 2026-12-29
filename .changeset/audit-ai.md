---
'@delightstack/ai': major
---

`createAiHandle()` now requires `models`, the list of chat models a client may request, and throws when it is missing or empty. A completion or stream request for any other model answers 400; `validateModel` still runs after the list. Add `models: [...]` to your `createAiHandle()` call.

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
