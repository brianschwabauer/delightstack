---
'@delightstack/websocket': minor
---

`connect(room, { query })` appends query params to the connection URL in dev, in prod and to an explicit `url`. Use `ws.connect(org_id, { query: { org: org_id } })` to name the org, which the default auth resolver reads as `?org=`.
