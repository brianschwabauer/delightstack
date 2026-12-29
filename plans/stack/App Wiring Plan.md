# App wiring — Design Spec

Status: not started

## Why

Every delightstack app writes the same server setup by hand. Seven apps have a
`hooks.server.ts` that imports delightstack (196 to 1,393 lines), and the shared
parts drift:

| Repeated piece | Where | What goes wrong |
|---|---|---|
| A Durable Object stub cast to `AuthServer` | `as unknown as AuthServer` 23 times in 8 apps | `getAuthServer` is typed to return `AuthServer`, but a stub is `DurableObjectStub<AuthServer>`. Every app casts, and the cast hides real type errors. |
| Org from the URL | foreverfamily, scoopline and markable each write a resolver | auth has a default resolver, but it has no remembered-org cookie, no bare-path redirect and no first-org fallback, so apps replace it. The copies differ: scoopline drops a stale cookie, foreverfamily keeps it, and markable (a personal-org app) falls back to the user's first org. |
| `handleError` | every app | scoopline returns the raw message of any 5xx error to the client (SQLite text included); foreverfamily masks it. The safe version should be the default. |
| Handle order | every app | auth, then database, websocket, images and AI handles, then the app's own guards, in a `sequence` the app has to get right. |
| Dev proxy, Sentry wrapping, auth route rate limits | 4 to 7 apps each | written per app with small differences |

The `create-delightstack` CLI would have to generate all of this. Building the
wiring first leaves the template much less to generate.

## Decision for Brian: new package or additions to existing ones

**Option A: a new `@delightstack/app` package** with one
`createAppHooks({ auth, database, websocket, ... })` that returns `handle` and
`handleError`. It would need every other package as a dependency, or as optional
peers that it imports dynamically. Dynamic imports of optional peers get stubbed
by Vite unless each app lists them in `optimizeDeps.include` (a trap this repo
has already hit).

**Option B (recommended): put each piece in the package it belongs to**, plus a
documented handle order. There's no new package and no optional peers. Each fix
also helps apps that don't use the rest.

| Piece | Goes in |
|---|---|
| Typed stubs | auth (accept a stub), utilities (`getStub`) |
| Org routing | auth `/sveltekit` |
| Safe error handler | utilities |
| Handle order | a `createAppHandle` in auth `/sveltekit` that takes the other handles as arguments (no imports of them) |

Recommendation: B, 8/10.

## Pieces (Option B)

### 1. Typed Durable Object stubs (auth, utilities)

- `getAuthServer` returns `AuthServer | DurableObjectStub<AuthServer> | undefined`.
  The handler only calls RPC methods, which both types expose. `undefined` is
  for prerendered routes, which have no bindings: markable returns
  `undefined as unknown as AuthServer` there today, and the handler should skip
  auth for that request instead.
- `getStub<T extends Rpc.DurableObjectBranded>(namespace: DurableObjectNamespace<T> | undefined, name: string)`
  in utilities returns `DurableObjectStub<T> | undefined`. That replaces the
  `ns.get(ns.idFromName(name)) as unknown as X` lines.
- Same change for the other handles that take a stub (database, websocket,
  rate limiter), checked one by one.

### 2. Org routing (auth `/sveltekit`)

Matches the URL shape Brian chose on 2026-12-02: `/[org_id]/...`, and bare
paths redirect to the last-used org, else the only org, else a picker.

```ts
createOrgRouting({
  /** Path areas that live under an org: '/admin', '/app', ... */
  areas: ['/app', '/admin'],
  /** Cookie that remembers the last org (default 'last_org') */
  cookie?: string,
  picker_path: '/orgs',
  onboarding_path: '/onboarding',
  signin_path: '/signin',
  /** With no org named: 'only' picks the only org (default); 'first' picks the
   *  first one, for personal-org apps like markable */
  fallback?: 'only' | 'first',
}) => {
  resolveOrgId,        // pass to createAuthHandle({ resolveOrgId })
  handle,              // bare-path redirects + remembers the org in the cookie
  matcher,             // param matcher for the 20-char generateID() format
}
```

Resolution order, the one scoopline has: URL param, `?org=`, `Org-ID` header,
the cookie (deleted when it names an org the user left), the only org. A URL
naming an org the user isn't in resolves to `null` and never falls through to
another org. That's the scoopline behavior, because a foreverfamily-style
fallback renders org B's data under org A's URL. Brian should confirm (open
question 1).

### 3. Safe error handler (utilities)

```ts
createErrorHandler({ capture?: (error, event) => void }): HandleServerError
```

- A `DelightError`, or any status below 500, returns its message.
- Anything else returns "Something went wrong on our end" with status 500.
  It's logged and handed to `capture` (Sentry, or the logging package later).
- The response carries a `request_id` when one is on `event.locals`.

### 4. Handle order (auth `/sveltekit`)

```ts
export const handle = createAppHandle({
  dev,            // createDevHandle when set
  auth,           // createAuthHandle(...)
  org,            // createOrgRouting(...).handle
  services: [databaseHandle, websocketHandle, imageHandle, aiHandle],
  app: [myGuards],
});
```

This is a `sequence` in the right order, with nothing imported from the
packages it orders. The docs page lists the order and why each step comes where
it does.

## Migration

Apply to each app in its own repo, one commit per app:
- remove the casts;
- swap the org resolver for `createOrgRouting`;
- swap `handleError` for `createErrorHandler`;
- check that the app's own guards still run after auth.

Start with scoopline, which has the cleanest org code, then foreverfamily and
markable. Every app needs a version bump.

## Checklist

1. auth: widen `getAuthServer`; add `createOrgRouting` and `createAppHandle`, with tests
   for each resolution branch and redirect.
2. utilities: `getStub`, `createErrorHandler`, with tests (the 5xx masking especially).
3. database, websocket, rate-limiter: accept stubs without casts.
4. example-app: use all of it. It becomes the reference the CLI copies.
5. Docs: "Wiring an app" page with the full `hooks.server.ts`.
6. Migrate the apps (separate repos, separate approval).

## Difficulty

5/10 overall. The code is small; the risk is in the migration, since
`hooks.server.ts` guards every request in each app.

## Open questions

1. When the URL names an org the user isn't in, should it 404 (scoopline) or
   fall back to another org (foreverfamily)? Recommended: 404 or redirect to the
   picker, never render another org under that URL.
2. Should `createAppHandle` also own auth route rate limiting? Four apps write
   it; it would need the rate-limiter package as an argument, like the other
   handles.
