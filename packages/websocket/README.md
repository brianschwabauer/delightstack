# @delightstack/websocket

Real-time WebSocket layer for SvelteKit apps on Cloudflare Workers. Room-scoped connections, reactive presence tracking, typed custom events, and DatabaseClient integration — all backed by a single Durable Object per room with hibernation support.

## Features

- **Room-scoped connections** — One Durable Object per room/org. All WebSocket connections within a room share the same instance, enabling broadcast and presence tracking.
- **Hibernation API** — Uses Cloudflare's WebSocket Hibernation API for efficient connection management. The DO sleeps between messages and recovers session state from serialized attachments.
- **SharedWorker multiplexing** — A single SharedWorker manages WebSocket connections across all browser tabs. The worker tracks which tabs are in each room, including tabs that close or crash without disconnecting, so a room's connection stays open exactly as long as a tab is listening.
- **Reactive presence** — `ws.sessions` is a Svelte 5 `$state` array that auto-updates from `session:list`, `session:connected`, and `session:disconnected` events. Always up-to-date when your listeners fire.
- **Typed custom events** — Pass a custom event map as a generic parameter for fully typed `on()` and `once()` listeners, while built-in events remain typed automatically.
- **Typed session metadata** — Generic `Meta` parameter controls the shape of session metadata. Defaults to `AuthSessionMeta` for apps using `@delightstack/auth`. Pass your own type for custom metadata.
- **Lifecycle hooks** — `onConnect`, `onDisconnect`, and `onMessage` hooks on the server for side effects like logging, analytics, or database writes.
- **Automatic reconnection** — Exponential backoff with jitter (1s → 30s cap) and 30s client-side ping keep-alive.
- **Rate limiting** — Built-in token bucket rate limiter on the server (per session, configurable burst and refill).
- **DatabaseClient integration** — `ws.databaseHooks()` wires entity change events into `DatabaseClient` for automatic real-time sync of local data.
- **SvelteKit Handle** — `createWebsocketHandle()` intercepts upgrade requests, checks their `Origin`, authorizes via `@delightstack/auth` locals or a custom callback, and forwards to the Durable Object for the authorized room.

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│  Browser                                                        │
│                                                                 │
│  ┌──────────┐  ┌───────────┐  ┌──────────┐                      │
│  │  Tab 1   │  │  Tab 2    │  │  Tab 3   │    WebsocketClient   │
│  │  (Svelte)│  │  (Svelte) │  │  (Svelte)│    per tab           │
│  └────┬─────┘  └─────┬─────┘  └─────┬────┘                      │
│       │              │              │                           │
│       └──────────────┼──────────────┘                           │
│                      │  BroadcastChannel (per room)             │
│               ┌──────┴──────┐                                   │
│               │ SharedWorker│  Single WebSocket per room        │
│               │(postMessage)│  Tab tracking, reconnection       │
│               └──────┬──────┘                                   │
└──────────────────────┼──────────────────────────────────────────┘
                       │  wss://
                       ▼
┌──────────────────────────────────────────────────────────────────┐
│  Cloudflare Worker                                               │
│                                                                  │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │  createWebsocketHandle()                                   │  │
│  │  1. Match /api/websocket upgrade requests, check Origin    │  │
│  │  2. Authorize (auth locals or custom callback)             │  │
│  │  3. Forward to the authorized room's Durable Object        │  │
│  └────────────────────────┬───────────────────────────────────┘  │
│                           │  RPC                                 │
│                           ▼                                      │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │  WebsocketServer (Durable Object, one per room)            │  │
│  │                                                            │  │
│  │  • Hibernation API (sleep between messages)                │  │
│  │  • Session tracking with serialized attachments            │  │
│  │  • Broadcast, presence, entity change notifications        │  │
│  │  • Rate limiting (token bucket per session)                │  │
│  │  • Lifecycle hooks (onConnect, onDisconnect, onMessage)    │  │
│  └────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────┘
```

**SharedWorker multiplexing:** The browser runs a single SharedWorker that holds one WebSocket per room. Multiple tabs subscribe via BroadcastChannel. When the last tab leaves a room, the worker tears down its connection. A tab that closes, crashes or reloads never calls `disconnect()`, so each tab holds a Web Lock for its lifetime and the worker waits on it: when the worker is granted the lock, the tab is gone and leaves every room it was in. When the worker cannot watch a tab's lock (no Web Locks, as on an insecure origin), the tab leaves its room on `pagehide` instead, including when the page goes into the back/forward cache. A page restored from that cache joins its room again. A tab that joins a room whose socket is already open is sent the current status and session list. In dev mode, a regular Worker is used instead (Vite HMR doesn't support SharedWorker).

**Hibernation API:** The Durable Object uses `acceptWebSocket()` and hibernation callbacks (`webSocketMessage`, `webSocketClose`, `webSocketError`). Between messages, the DO can be evicted from memory. On wake, it recovers session metadata from `deserializeAttachment()`. Automatic ping/pong is handled by `setWebSocketAutoResponse()`.

**Room isolation:** Each room (typically an org_id) gets its own Durable Object instance. Connections in different rooms are completely isolated — no cross-room broadcasts or presence leakage.

## Quickstart

### 1. Create the Durable Object

```typescript
// src/lib/server/websocket.do.ts
import { WebsocketServer } from '@delightstack/websocket/worker';

export class WebsocketDO extends WebsocketServer {
	constructor(ctx: DurableObjectState, env: Env) {
		super({}, ctx, env);
	}
}
```

### 2. Add to `wrangler.toml`

```toml
[[durable_objects.bindings]]
name = "WS"
class_name = "WebsocketDO"
```

### 3. Wire the SvelteKit Handle

```typescript
// src/hooks.server.ts
import { sequence } from '@sveltejs/kit/hooks';
import { createWebsocketHandle } from '@delightstack/websocket/server';

const websocketHandle = createWebsocketHandle({
	// session_meta is what authorization returned; with @delightstack/auth its
	// room is the org from auth locals
	getWebsocket: (event, session_meta) => {
		if (!session_meta.room) return undefined;
		const platform = event.platform as App.Platform;
		return platform.env.WS.get(platform.env.WS.idFromName(session_meta.room));
	},
});

export const handle = sequence(authHandle, websocketHandle);
```

Works with SvelteKit 2 and 3. On SvelteKit 3 there is no `event.platform`: read the bindings from `env`, imported from `cloudflare:workers`.

### 4. Connect from the client

```typescript
// src/lib/websocket.ts
import { WebsocketClient } from '@delightstack/websocket/client';

export const ws = new WebsocketClient({ dev: import.meta.env.DEV });
```

```svelte
<script>
	import { ws } from '$lib/websocket';
	import { org_id } from '$lib/auth'; // from AuthClient or similar

	$effect(() => {
		ws.connect(org_id);
		return () => ws.disconnect();
	});
</script>

<p>Status: {ws.status}</p><p>Online: {ws.sessions.length} users</p>
```

## Server

### WebsocketServerConfig

| Option                            | Type                                            | Default | Description                                                                                 |
| --------------------------------- | ----------------------------------------------- | ------- | ------------------------------------------------------------------------------------------- |
| `onMessage`                       | `(message, session, server) => message \| void` | —       | Handle incoming client messages. Return a message to reply, or void.                        |
| `onConnect`                       | `(session, server) => void`                     | —       | Called after connection setup (session:list sent, session:connected broadcast).             |
| `onDisconnect`                    | `(session, server) => void`                     | —       | Called after disconnect (session:disconnected broadcast). Session metadata still available. |
| `rate_limit.max_tokens`           | `number`                                        | `30`    | Max burst size for the token bucket rate limiter.                                           |
| `rate_limit.refill_every_seconds` | `number`                                        | `10`    | Seconds between token refills (1 token per interval).                                       |
| `rate_limit.ephemeral_events`     | `string[]`                                      | —       | Event names, or prefixes ending in `:`, that use the separate ephemeral bucket.             |
| `rate_limit.ephemeral_max_tokens` | `number`                                        | `60`    | Max burst size for the ephemeral bucket.                                                    |
| `rate_limit.ephemeral_refill_every_seconds` | `number`                              | `1/30`  | Seconds per refilled ephemeral token (30 a second).                                         |
| `filterEntityChange`              | `(change, session) => boolean`                  | —       | Withhold an `entity:*` event from a session. `change` carries `action`, `entity_type`, `id`, `data` and `sparse`. |
| `max_message_bytes`               | `number`                                        | `65536` | Largest incoming text message. A bigger one is answered with an `error` event (413) and never parsed. |

### WebsocketServer API

| Method                                                    | Description                                                                        |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `broadcast(message, exclude?)`                            | Send a message to all connected clients. Optionally exclude one WebSocket.         |
| `send(ws, message)`                                       | Send a message to a specific connection.                                           |
| `sendToUser(user_id, message)`                            | Send a message to every connection of one user (`meta.user_id`). Returns how many received it. |
| `sendToSession(ws_session_id, message)`                   | Send a message to one connection by its `ws_session_id`. Returns whether it was sent. |
| `closeUser(user_id)`                                      | Close every connection of one user, e.g. when they lose access to the room. Their clients reconnect and are authorized again. Returns how many were closed. |
| `closeUserSession(user_session_id)`                       | Close the connections opened under one sign-in (`meta.user_session_id`), e.g. when it is revoked. Returns how many were closed. |
| `entityChanged(action, entity_type, id, data?, sparse?)`  | Broadcast an entity change event (called by DatabaseServer after CRUD operations). |
| `entitiesChanged(changes)`                                | Batched `entityChanged()`: one call per DatabaseServer flush, still one frame per change to clients. |
| `getActiveSessions()`                                     | Returns metadata for all active sessions (filters out closed/closing connections). |

### Lifecycle hooks

```typescript
export class WebsocketDO extends WebsocketServer {
	constructor(ctx: DurableObjectState, env: Env) {
		super(
			{
				onConnect: (session, server) => {
					console.log(`${session.meta?.user_name} joined`);
					console.log(`${server.getActiveSessions().length} users online`);
				},
				onDisconnect: (session) => {
					console.log(`${session.meta?.user_name} left`);
				},
				onMessage: (msg, session, server) => {
					if (msg.event === 'chat:message') {
						server.broadcast(msg); // relay to everyone
					}
				},
			},
			ctx,
			env,
		);
	}
}
```

### Custom metadata

```typescript
interface MyMeta {
	role: string;
	color: string;
}

export class WebsocketDO extends WebsocketServer<MyMeta> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(
			{
				onConnect: (session) => {
					console.log(session.meta?.role); // typed as string | undefined
				},
			},
			ctx,
			env,
		);
	}
}
```

## Handle

### WebsocketHandleOptions

| Option            | Type                                              | Default            | Description                                                                             |
| ----------------- | ------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------- |
| `path`            | `string`                                          | `'/api/websocket'` | URL path to intercept for WebSocket upgrades.                                           |
| `getWebsocket`    | `(event, session_meta) => { fetch } \| undefined` | —                  | Returns the DO stub for an authorized upgrade. `session_meta` is what authorization returned: pick the DO from `session_meta.room`, never from the request. Return `undefined` if unavailable. |
| `authorize`       | `(event) => session_meta \| undefined`            | Auth locals        | Custom authorization. Return session metadata to allow, `undefined` to reject with 401. |
| `allowed_origins` | `string[]`                                        | —                  | Origins besides the request's own that may open a socket from a browser.                |

### Origin check

A WebSocket handshake carries the user's cookies but is not covered by SvelteKit's CSRF check, so the handle refuses (403) an upgrade whose `Origin` header is neither on the request's own host nor listed in `allowed_origins`. An `http:` origin is refused for a request served over `https:`, even on the same host, since a network attacker can forge one. An upgrade with no `Origin` header did not come from a browser page and is allowed. `allowed_origins` entries are compared as origins, so case and a trailing slash do not matter.

A refused origin looks like a connection that never opens (the worker cannot read a refused upgrade's status), so when a cross-origin client keeps reconnecting, check `allowed_origins` first.

```typescript
createWebsocketHandle({
	allowed_origins: ['https://admin.example.com'],
	getWebsocket: (event, session_meta) => {
		/* ... */
	},
});
```

### Default authorization

When no `authorize` callback is provided, the handle uses `@delightstack/auth` locals:

```typescript
// Checks locals.session, locals.user, locals.org_id, locals.org
// Returns: { room: org_id, meta: { user_id, user_name, user_auth_id, user_session_id, permission } }
// Returns undefined (401) if any are missing
```

### Custom authorization

`authorize` decides the room; `getWebsocket` routes to the room it returned. Never read the room from the request in `getWebsocket`: anyone could change it.

```typescript
const websocketHandle = createWebsocketHandle({
	authorize: (event) => {
		const token = event.url.searchParams.get('token');
		const user = verifyToken(token);
		const room = event.url.searchParams.get('room');
		if (!user || !room || !userMayJoin(user, room)) return undefined;
		return { room, meta: { user_id: user.id, role: user.role } };
	},
	getWebsocket: (event, session_meta) => {
		if (!session_meta.room) return undefined;
		const platform = event.platform as App.Platform;
		return platform.env.WS.get(platform.env.WS.idFromName(session_meta.room));
	},
});
```

## Client

### WebsocketClientConfig

| Option | Type      | Default            | Description                                                         |
| ------ | --------- | ------------------ | ------------------------------------------------------------------- |
| `path` | `string`  | `'/api/websocket'` | WebSocket endpoint path (used to build URL from `window.location`). |
| `url`  | `string`  | —                  | Full WebSocket URL override. Takes precedence over `path`.          |
| `dev`  | `boolean` | `false`            | Use regular Worker instead of SharedWorker (for Vite HMR).          |

### Reactive state

| Property       | Type                           | Description                                                       |
| -------------- | ------------------------------ | ----------------------------------------------------------------- |
| `ws.status`    | `ConnectionStatus`             | `'disconnected' \| 'connecting' \| 'connected' \| 'reconnecting' \| 'unauthorized'` |
| `ws.connected` | `boolean`                      | Derived from `status === 'connected'`                             |
| `ws.isLive`    | `boolean`                      | Whether the change feed can be trusted: `true` while connected and for 60 seconds after a drop, `false` before the first connection or after a longer outage. `DatabaseClient` reads it through `databaseHooks()`. |
| `ws.sessions`  | `readonly SessionInfo<Meta>[]` | Currently connected sessions. Auto-updates from session events.   |

All properties are Svelte 5 `$state`/`$derived` and trigger reactive updates in templates.

### Methods

| Method                  | Description                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------- |
| `connect(room, { query })` | Connect to a room. Safe to call multiple times — handles room switching automatically. `query` params are appended to the connection URL. |
| `disconnect()`          | Disconnect and clean up. Event listeners are preserved for reconnection. Safe to call without awaiting right before `connect()` (an effect cleanup): the two run in order. |
| `checkConnection()`     | Reconnect now if the socket is down, or probe it if it only looks up. Runs on its own when the tab becomes visible, regains focus or comes back online. |
| `destroy()`             | Full teardown — disconnects and removes all event listeners.                           |
| `send(message)`         | Send a message to the server. Throws if not connected.                                 |
| `on(event, callback)`   | Subscribe to an event. Returns an unsubscribe function.                                |
| `once(event, callback)` | Subscribe to an event once. Auto-removes after first invocation.                       |
| `databaseHooks()`       | Returns hooks for `DatabaseClientConfig.hooks` (real-time entity sync).                |

`query` is appended to the URL in dev, in prod and to an explicit `url`; `undefined` values are skipped. A WebSocket cannot send headers, so this is how a tab names its org when two tabs are on two orgs. The default auth resolver reads `?org=`:

```typescript
await ws.connect(org_id, { query: { org: org_id } });
```

The query belongs to the room. The connection is keyed by room and shared by every tab on it, so give one room one query.

### Event listeners

```typescript
// Built-in events (always typed)
ws.on('session:connected', (msg) => {
	console.log(msg.ws_session_id, msg.meta?.user_name, msg.num_connections);
});

ws.on('session:disconnected', (msg) => {
	console.log(msg.ws_session_id, msg.num_connections);
});

ws.on('session:list', (msg) => {
	console.log(msg.sessions); // full session list on connect
});

ws.on('entity:created', (msg) => {
	console.log(msg.entity_type, msg.id, msg.data);
});

ws.on('error', (msg) => {
	console.log(msg.message, msg.status);
});

// Transport lifecycle
ws.on('ws:connected', () => console.log('WebSocket connected'));
ws.on('ws:disconnected', () => console.log('WebSocket disconnected'));
// Connected again after a drop: anything sent meanwhile was missed
ws.on('ws:reconnected', () => refetchWhatMatters());

// Wildcard — receives all events
ws.on('*', (msg) => console.log(msg.event));

// String fallback — any event name works at runtime
ws.on('my-custom-event', (msg) => console.log(msg));
```

### Typed custom events

Pass a custom event map as the second generic parameter for full type inference:

```typescript
type MyEvents = {
	'chat:message': { event: 'chat:message'; text: string; sender: string };
	'cursor:move': { event: 'cursor:move'; x: number; y: number };
};

const ws = new WebsocketClient<AuthSessionMeta, MyEvents>();

ws.on('chat:message', (msg) => {
	msg.text; // string
	msg.sender; // string
});

ws.on('cursor:move', (msg) => {
	msg.x; // number
	msg.y; // number
});

// Built-in events still fully typed
ws.on('session:connected', (msg) => msg.meta?.user_name);
```

### Presence tracking

```svelte
<script>
	import { ws } from '$lib/websocket';
</script>

{#if ws.connected}
	<p>{ws.sessions.length} user(s) online</p>
	<ul>
		{#each ws.sessions as session}
			<li>{session.meta?.user_name ?? 'Anonymous'}</li>
		{/each}
	</ul>
{/if}
```

`ws.sessions` updates before event listeners fire, so `ws.sessions` is always current inside `on('session:connected', ...)` callbacks.

### DatabaseClient integration

Wire WebSocket entity change events into `DatabaseClient` for automatic real-time sync:

```typescript
import { WebsocketClient } from '@delightstack/websocket/client';
import { DatabaseClient } from '@delightstack/database/client';

const ws = new WebsocketClient({ dev: import.meta.env.DEV });
const db = new DatabaseClient({
	tables,
	db_name: `org:${org_id}`,
	hooks: ws.databaseHooks(),
});
```

When the server broadcasts `entity:created`, `entity:updated`, or `entity:deleted`, the DatabaseClient automatically syncs the affected entity type, keeping local data and all reactive searches up to date. After a reconnect it runs a catch-up sync for whatever changed while the socket was down.

## Built-in Events

| Event                  | Direction                   | Description                                                                            |
| ---------------------- | --------------------------- | -------------------------------------------------------------------------------------- |
| `session:list`         | Server → Client             | Sent to a newly connected client with all active sessions. The worker also sends its copy to a tab that joins an open connection. |
| `session:connected`    | Server → Client (broadcast) | Broadcast when a new user connects.                                                    |
| `session:disconnected` | Server → Client (broadcast) | Broadcast when a user disconnects.                                                     |
| `entity:created`       | Server → Client (broadcast) | Entity was created (from `entityChanged()`).                                           |
| `entity:updated`       | Server → Client (broadcast) | Entity was updated.                                                                    |
| `entity:deleted`       | Server → Client (broadcast) | Entity was deleted.                                                                    |
| `error`                | Server → Client (direct)    | Error sent to a specific connection (parse error, rate limit, etc.).                   |
| `ping` / `pong`        | Bidirectional               | Keep-alive handled automatically by hibernation API and client worker.                 |
| `__ws_status`          | Worker → Client (internal)  | Internal status broadcast from SharedWorker to tabs. Not dispatched to user listeners. |

## Reconnection

The SharedWorker handles reconnection automatically with exponential backoff:

```
Attempt 1:  ~1s    (1000ms × 2⁰ ± 30% jitter)
Attempt 2:  ~2s    (1000ms × 2¹ ± 30% jitter)
Attempt 3:  ~4s    (1000ms × 2² ± 30% jitter)
...
Attempt 15: ~30s   (capped at 30s)
Attempt 20+: ~30s  (keeps retrying)
```

When an attempt closes before it ever opened, the worker asks the same URL once over plain HTTP; a `401` or `403` stops the retries and sets `ws.status` to `'unauthorized'` until `connect()` is called again or the tab wakes up (visible, focused, back online).

The client also sends a `ping` every 30 seconds to detect dead connections and keep the WebSocket alive through proxies. The server responds with `pong` via the hibernation auto-response.

## Rate Limiting

The server applies a token bucket rate limiter per session:

- **Default:** 30 tokens max, refills 1 token every 10 seconds
- When a client exceeds the limit, it receives an `error` event with status 429. A refused message costs no token, so the client is allowed again as soon as one refills
- Events listed in `ephemeral_events` (presence cursors) use a separate bucket: 60 tokens max, refilling 30 a second
- Stale buckets (inactive >10 minutes) are cleaned up when the map exceeds 100 entries

```typescript
export class WebsocketDO extends WebsocketServer {
	constructor(ctx: DurableObjectState, env: Env) {
		super(
			{
				rate_limit: {
					max_tokens: 50,
					refill_every_seconds: 5,
				},
			},
			ctx,
			env,
		);
	}
}
```

## Types

### Session metadata

```typescript
// Default metadata (when using @delightstack/auth)
type AuthSessionMeta = {
	user_id?: string;
	user_name?: string;
	user_auth_id?: string;
	user_session_id?: string;
	permission?: number;
};

// Full session metadata (stored in WS attachment)
interface WebsocketSessionMeta<Meta = AuthSessionMeta> {
	ws_session_id: string; // unique per connection, generated by the DO
	room?: string; // room/org ID
	meta?: Meta; // app-specific metadata
}

// Client-side session info (used by ws.sessions)
type SessionInfo<Meta> = {
	ws_session_id: string;
	meta?: Meta;
};
```

### Message types

```typescript
type WebsocketMessage =
	| EntityChangedMessage // entity:created/updated/deleted
	| SessionConnectedMessage // session:connected
	| SessionDisconnectedMessage // session:disconnected
	| SessionListMessage // session:list
	| ErrorMessage // error
	| PingMessage // ping
	| PongMessage // pong
	| CustomMessage; // { event: string; [key: string]: unknown }
```

## Design Decisions

**Why a SharedWorker?** Multiple tabs in the same app would each open their own WebSocket connection, doubling presence counts and wasting server resources. A SharedWorker holds a single connection per room and fans out events to all tabs via BroadcastChannel. Tracking tabs by id, with a Web Lock per tab, ensures the connection is torn down only when the last tab leaves or closes.

**Why BroadcastChannel (not MessagePort)?** BroadcastChannel is simpler than managing MessagePort pairs and naturally supports the one-to-many fan-out pattern. All tabs listening on the same channel name receive every message. No need to track which tabs exist or route messages manually.

**Why a hand-written RPC?** The SharedWorker communicates via `postMessage`. Tabs call five worker methods (`connect`, `disconnect`, `send`, `nudge`, `getStatus`), so a small request/response layer (request id, method, arguments; result or a `DelightError`) covers it without a dependency, and a `DelightError` thrown in the worker arrives in the tab as a `DelightError`.

**Why room-scoped Durable Objects?** One DO per room means all connections in a room share the same in-memory state (sessions map, rate limit buckets). Broadcast is a simple loop over `ctx.getWebSockets()`. No external pub/sub or message broker needed. Different rooms are fully isolated.

**Why not store presence in SQLite?** Session data is ephemeral — it only matters while the connection is alive. Storing it in the DO's in-memory `Map` (with serialized attachment for hibernation recovery) is simpler and faster than writing to SQLite on every connect/disconnect.

**Why separate `onConnect`/`onDisconnect` from `onMessage`?** Connection lifecycle events have different semantics than client messages. `onConnect` fires after the WebSocket is fully set up (session:list sent, session:connected broadcast), so it's safe to use for side effects. `onMessage` only fires for client-sent messages, after rate limiting and validation.

## Exports

### `@delightstack/websocket/worker`

Import in your Worker entry point: it depends on `cloudflare:workers`, which only resolves in the Workers runtime.

| Export                  | Description                                   |
| ----------------------- | --------------------------------------------- |
| `WebsocketServer`       | Durable Object base class for WebSocket rooms |
| `WebsocketServerConfig` | Type for `WebsocketServer` constructor config |

### `@delightstack/websocket/server`

| Export                   | Description                                             |
| ------------------------ | ------------------------------------------------------- |
| `createWebsocketHandle`  | SvelteKit Handle factory for WebSocket upgrade requests |
| `WebsocketHandleOptions` | Type for `createWebsocketHandle` options                |
| `WebsocketServer`        | Type only (the class is in `/worker`)                   |
| `WebsocketServerConfig`  | Type for `WebsocketServer` constructor config           |

### `@delightstack/websocket/client`

| Export                  | Description                                   |
| ----------------------- | --------------------------------------------- |
| `WebsocketClient`       | Reactive WebSocket client for Svelte 5        |
| `WebsocketClientConfig` | Type for `WebsocketClient` constructor config |

### `@delightstack/websocket/types`

| Export                        | Description                                                       |
| ----------------------------- | ----------------------------------------------------------------- |
| `WebsocketMessage`            | Union of all message types                                        |
| `EntityChangedMessage`        | Entity change event message                                       |
| `SessionConnectedMessage`     | Session connected broadcast message                               |
| `SessionDisconnectedMessage`  | Session disconnected broadcast message                            |
| `SessionListMessage`          | Session list message (sent on connect)                            |
| `ErrorMessage`                | Error event message                                               |
| `PingMessage` / `PongMessage` | Keep-alive messages                                               |
| `CustomMessage`               | Extensible custom event message                                   |
| `AuthSessionMeta`             | Default metadata shape for `@delightstack/auth`                   |
| `WebsocketSessionMeta`        | Full session metadata (ws_session_id, room, meta)                 |
| `SessionInfo`                 | Client-side session info (ws_session_id, meta)                    |
| `ConnectionStatus`            | `'disconnected' \| 'connecting' \| 'connected' \| 'reconnecting' \| 'unauthorized'` |
| `EntityChangeEvent`           | Entity change event for DatabaseClient integration                |

## Project Structure

```
packages/websocket/
├── index.ts                          # Root entry — re-exports types
│
├── types/
│   ├── index.ts                      # Type barrel exports
│   └── message.type.ts               # All message types, session metadata, connection status
│
├── server/
│   ├── index.ts                      # Server barrel exports
│   ├── websocket.server.ts           # WebsocketServer Durable Object (hibernation, broadcast, rate limiting)
│   └── websocket.handler.ts          # createWebsocketHandle() — SvelteKit Handle for WS upgrades
│
├── client/
│   ├── index.ts                      # Client barrel exports
│   ├── websocket.client.svelte.ts    # WebsocketClient reactive class (presence, typed events)
│   ├── websocket.worker.ts           # SharedWorker — connection management, reconnection, ping, tab tracking
│   └── websocket.worker.init.ts      # Worker singleton factory (SharedWorker vs Worker), tab lock, RPC client
│
├── worker/
│   └── index.ts                      # Worker entry — WebsocketServer (needs cloudflare:workers)
│
├── package.json
└── tsconfig.json
```
