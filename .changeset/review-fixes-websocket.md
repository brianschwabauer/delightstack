---
'@delightstack/websocket': minor
---

- A connection ends when the session it was authorized with expires. The default `authorize` stores the session JWT's expiry as `expires_at`; once it passes, the server closes the connection (code 4001) before delivering anything else, and the client reconnects and is authorized again. Before, a user removed from an org kept receiving every change until their connection happened to drop.
- New `closeUser(user_id)` and `closeUserSession(user_session_id)` close a user's connections right away (code 4003), for example from auth's `onOrgMemberChanged` and `onSignOut` hooks.
- New `sendToUser(user_id, message)` and `sendToSession(ws_session_id, message)` send to one user's connections or to a single connection instead of the whole room.
- A connection the server drops (dead or expired) now runs `onDisconnect`.
