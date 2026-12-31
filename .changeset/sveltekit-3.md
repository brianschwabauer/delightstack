---
'@delightstack/auth': minor
'@delightstack/websocket': minor
'@delightstack/stripe': minor
'@delightstack/mcp': minor
'@delightstack/utilities': minor
'@delightstack/database': patch
---

Works with SvelteKit 3 as well as SvelteKit 2.

- The peer range is `^2.0.0 || ^3.0.0`, and the types resolve in both.
- `createDevHandle` takes `env`: pass `env` from `cloudflare:workers`, where SvelteKit 3's Cloudflare adapter keeps the bindings. Without it, it patches `event.platform.env` as before.
- Auth reads a visitor's place from the request when there is no `event.platform`, so sessions keep their city and country.
- The auth and billing guards can send people to a sign-in or pricing page on another domain, which SvelteKit 3 otherwise refuses.
