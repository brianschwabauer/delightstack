---
'@delightstack/ai': minor
---

- A stream started for a user (`user_id`, which the handle always sets) goes to that user's websocket connections only. Before, every chunk went to the whole room, so anyone else in the org could read the reply. The `ws` channel now needs `sendToUser` as well as `broadcast`; `WebsocketServer` from `@delightstack/websocket` has both. A stream with no `user_id` still goes to the whole room.
