# @delightstack/auth

## 2.1.0

### Minor Changes

- de77ce5: Works with SvelteKit 3 as well as SvelteKit 2.

  - The peer range is `^2.0.0 || ^3.0.0`, and the types resolve in both.
  - `createDevHandle` takes `env`: pass `env` from `cloudflare:workers`, where SvelteKit 3's Cloudflare adapter keeps the bindings. Without it, it patches `event.platform.env` as before.
  - Auth reads a visitor's place from the request when there is no `event.platform`, so sessions keep their city and country.
  - The auth and billing guards can send people to a sign-in or pricing page on another domain, which SvelteKit 3 otherwise refuses.

### Patch Changes

- Updated dependencies [de77ce5]
  - @delightstack/utilities@2.1.0

## 2.0.2

### Patch Changes

- 46abfa5: A session that ended elsewhere no longer sends its browser in circles. When `POST /session/refresh` refuses a session (404: it is gone, 401: its account is), the answer now clears the session cookie, even when its token hasn't expired yet. Before, that token went on reading as signed in, so an app that sends the person to its sign-in page in `onRefreshFailed` was sent straight back.

  `onRefreshFailed` is now called only for those two answers. A 429 or any other error is retried like a 5xx, and a refresh that couldn't reach the session answers 503 instead of 401.

## 2.0.1

### Patch Changes

- 8034b1f: `browser`, `os` and `device` on a request's meta and on every session `listSessions` returns are now filled in from the user agent, so a list of signed-in devices can say "Safari on iPhone". They were typed but always empty. Sessions saved before this get them too.
- 9e06ebd: Published straight from the repository's release workflow with npm trusted publishing, without a stored token.
- Updated dependencies [9e06ebd]
  - @delightstack/utilities@2.0.1

## 2.0.0

### Major Changes

- dbb2951: The org admin routes (inviting, listing and changing invitations, renaming the org, changing or removing members) now check the caller's current membership in the Durable Object instead of the permissions in their session token. Someone removed from an org or demoted from admin is refused straight away, where before their token kept granting admin until it expired, long enough to invite themselves back. The owner still always counts as an admin.

  `locals.setPreferences()` and `locals.setOrgState()` called from a load, form action, endpoint or later handle now reach the browser. The auth handle used to write their cookies after SvelteKit had already built the response, so they were lost; it now adds them to the response as `Set-Cookie` headers, including a `Response` a later handle returned itself. `PATCH /org/:id/state` for an org other than the current one now sets its cookie too.

  Emailed links now open a page of your app instead of an API route, and tokens are only redeemed with a POST, so a mail scanner that opens a link first no longer uses up its single-use token, and the password reset link no longer leads to a 404. What your app must change:

  - Set `email.link_paths` to the page for each kind of email, for example `{ 'magic-link': '/signin/link', verification: '/verify-email', 'password-reset': '/reset-password' }`. The emailed link is that page with `?token=<jwt>`. Without `link_paths['password-reset']`, `POST /password/reset` fails with a 500 naming the option. A sign-in or verification email with no page set goes out without a link (with the code, when `email.code` is on).
  - On each page, read `token` from the URL and redeem it with a POST: `auth.signIn.emailToken({ token, invitation_id? })` (`POST /signin/email/verify`), `auth.emailVerification.confirmWithToken(token)` (`POST /email/verify/confirm`), or `auth.password.confirmReset(token, password)`. `GET /signin/email/verify` and `GET /email/verify/confirm` are gone, and the POST routes no longer echo a `redirect` back: your page decides where to go next.
  - Remove any code in your `sendEmail` that rewrote the `link` to point at your own pages: it already does.

  Every email now has to carry something the user can act on. With `email.sendEmail` set, `defineAuthConfig()` (and `createAuthHandle()`) throws at startup unless verification emails get a code (`email.code: true`) or a link (`email.link_paths.verification` with `email.link` on), because sign-up sends one. `POST /signin/email/magic` fails with a 500 naming the options when a sign-in email would carry neither. An app that sends email and has neither set must set one of them.

  Script on the page can no longer read the session token. `auth.jwt` is gone from `AuthClient`, `jwt` is gone from `AuthClientData`, `auth.toJSON()` and `locals.auth_client_data`, and the auth routes (sign-in, email link and code redemption, refresh, org switch, password change) no longer put `jwt` in their JSON bodies, so the client methods return `decoded_jwt` without it. The token lives only in the HttpOnly cookie. Code that read `auth.jwt`, `auth_client_data.jwt` or `jwt` from a client method's result must stop: requests from the browser are already authenticated by the cookie, and server code can still use `locals.jwt`. A client that sends the token as a `Bearer` header instead (a native app) sets the new `session.return_token: true` option to keep getting `jwt` in those bodies.

  Session refresh now rotates the token. Only the session's current token refreshes it; every token a rotation replaced in the last 60 seconds gets the current one back without rotating (requests already in flight; the newest 20 replaced tokens are kept); any older token presented again ends the session and logs a warning with the session id. A copied token therefore stops working once the owner's session refreshes, and using it after that signs the owner out. A session that has never rotated (one from before this release, when parallel refreshes could each mint a token) refreshes once from any validly signed token of its own instead of ending, so browsers holding one of those tokens stay signed in after the upgrade; that token gets the same 60 seconds, and after that first rotation the strict rule applies. `AuthDatabaseServer.refreshSession()` takes the presented token as a required third argument; a call without it (or with an empty one) is refused with a 400. Two columns are added to `user_session` by a schema upgrade. The handle now refreshes an expired token on its own only when it came from the session cookie. An expired token sent as a `Bearer` header or `?auth=` query is treated as no session on every route except `POST /session/refresh`, so the route answers 401: such a client calls `POST /session/refresh` with its expired token and uses the `jwt` it returns (which needs `session.return_token: true`).

  The handle rotates an expired session cookie only where the new cookie is sure to reach the browser, and at most once per request. On a WebSocket upgrade and on any auth route it no longer rotates: the request gets the session's current claims (permissions read now) from the new Durable Object method `readSessionClaims(user_session_id, presented_jwt)`, which accepts the same tokens `refreshSession()` does but writes nothing and never ends the session, and `locals.jwt` stays the token the request carried. The auth routes that issue a new token (refresh, org switch, org create, invitation accept, password change) then do the one rotation themselves, so a parallel request can no longer leave the browser holding a token from between two rotations. A laptop that wakes with an expired cookie and reconnects its WebSocket first is no longer signed out. On those requests `locals.session.exp` and `iat` come from the fresh claims and can be later than the expiry of the cookie the browser still holds.

  A rotated session cookie now reaches the browser on every response that passes back through the handle, including a `Response` a later handle returned itself (the database package's sync and CRUD routes, the WebSocket handle's non-101 answers, an app's own handle). A response that already sets it is left alone.

  An auth route response now sets the session cookie only when the token changed. Before, every auth route echoed the cookie it was sent, so a slow request (`PATCH /preference`, `GET /session`) answering after a refresh could put back the replaced token, which ended the session a minute later. Sign-in still sets it and sign-out still deletes it.

  A refresh that fails for any reason other than the Durable Object refusing the token (its 404), such as a Durable Object that could not be reached, now leaves the session cookie in place, so the next request tries again instead of the user being signed out.

  The browser client now retries an auto-refresh that failed for a passing reason. When the request gets no answer (offline) or a 5xx, it tries again after 5 seconds, doubling up to 5 minutes, until it succeeds or the server refuses the session. Only a refusal calls `onRefreshFailed`, as before. `destroy()` cancels a pending retry.

  `GET /signin/:vendor/callback` now answers 400 `oauth/invalid_state` when a linking flow comes back to a different signed-in user, or to nobody. Before, it was treated as a plain sign-in, which signed the provider account in (or signed it up) over whoever was signed in.

  A completed password reset now also clears the count of wrong `current_password`s for that sign-in method, so the owner doesn't meet a 429 when changing something right after resetting.

  Adding a passkey or an email sign-in method now needs the same proof as changing the password: `current_password` when the session's sign-in has a password, otherwise a session from the last 24 hours (`400` with `current_password_required` / `current_password_wrong`). Pass it as `auth.passkey.register(name, current_password)` and `auth.user.addEmailSignInMethod(email, password, current_password)`; the routes (`POST /passkey/options`, `POST /passkey`, `POST /user/signin-method/email`) take an optional `current_password`, and `POST /passkey/options` now needs a JSON body (`{}` is fine). The Durable Object methods `createPasskeyRegistrationOptions`, `verifyPasskeyRegistration` and `addEmailSignInMethod` now take the signed-in session's id instead of the user id, plus the password. Apps whose users sign in with a password must ask for it before these calls.

  Password guesses and emails are now throttled per address, in a new `auth_throttle` table. From the 5th wrong password in a row for an address (counted whether or not it has an account), it is locked for 30 seconds, doubling with each further wrong one up to 15 minutes; while locked, sign-in answers 429 even with the right password. The count starts again once the last wrong password is more than an hour old. `checkEmailAndPassword()` is counted and locked the same way as sign-in. A successful sign-in clears the count, and so do a sign-in by emailed code or link and a completed password reset, since they prove control of the mailbox. A wrong `current_password` (password change, adding a passkey or email, linking an account) is counted the same way but on its own count for the signed-in sign-in method, so a stranger failing the sign-in form can't stop the owner from proving it's them. Each address is sent at most 5 emails an hour of the kind anyone can trigger (sign-in code or link, password reset, sign-up verification) and, separately, at most 5 of the kind a signed-in user triggers for their own account (adding an email, resending their verification), so neither can use up the other's budget: over the cap, magic-link and password-reset requests answer as on success and send nothing, while a verification resend or an email add answers 429. `createEmailVerificationToken()` takes `signup: true` for the email sent at sign-up.

  The package no longer depends on zod, and the schema values (`EmailSignUp`, `EmailPasswordSignIn`, `UpdateUser`, `SessionToken`, `Passkey`, `OauthConfig` and the rest) are no longer exported, as zod schemas or otherwise. Only their types remain, with the same shape, now as plain interfaces; `AuthSessionToken`, `OauthApplicationSessionToken` and the four other session token kinds are now exported as types too, and `OauthToken['payload']` is `Record<string, unknown>` instead of `Record<string, any>`. An app that checked a body with one of the schemas (`.parse()`, `.safeParse()`, `.shape`, `.extend()`) must write its own check. The routes still check request bodies the same way: unknown keys are dropped, and a bad body answers 400 with an `errors` list naming every invalid field, with the same messages as before.

  Signing up when the address has already been sent 5 emails in the hour no longer answers 429 for an account it just created: the account is created, the response is the usual sign-up response, and the verification email is skipped. `POST /email/verify` (resend) still answers 429.

  Changing your password now rotates the session token the way a refresh does: the token it replaced still refreshes to the new one for 60 seconds, so requests already in flight with it no longer end the session as a replayed token.

  Authorizing an OAuth application (`POST /oauth/authorize`) now gives it the member's current permission in the org, read from the membership, instead of the permission in their session token, which could be up to an hour old. A member who was demoted gets the lower permission, and someone removed from the org is refused with a 403, so a former admin can no longer keep admin through an application's refresh token. `createOauthApplicationAuthorizationCode()` no longer takes a `permission`.

  Linking a provider account to a signed-in user now needs the same proof as adding a passkey, since a linked account signs in on its own and survives a password change. `GET /signin/:vendor` never links any more, signed in or not: it only signs in. Linking starts with `POST /signin/:vendor/connect` (body `{ current_password?, redirect?, prompt? }`), which answers `{ url }` for the browser to navigate to; in the browser call `auth.signIn.oauthConnect(vendor, { current_password, redirect_to, prompt })`. `GET /oauth/:vendor` is replaced the same way by `POST /oauth/:vendor/connect` (body `{ current_password?, redirect?, capabilities? }`), because a connected account with the profile scope can also sign its owner in, and `auth.oauth.connect()` now takes `current_password` and returns a promise. The Durable Object has a new `checkSignInProof(user_session_id, { current_password })`. This is a breaking change for apps that linked accounts with a plain link to `/signin/:vendor` or `/oauth/:vendor`: they must call the new client methods (or POST to the new routes) and ask for the password first when the user's sign-in has one.

  A 500 that the handle rewrites into the standard error body now keeps the session cookie. It used to drop a session cookie that the same request had just rotated, which ended the session a minute later. The preference and org-state cookies now get the same `Max-Age` from every path that writes them, and a WebSocket upgrade response passes through the handle untouched.

### Patch Changes

- Updated dependencies [e1c7472]
  - @delightstack/utilities@2.0.0

## 1.9.1

### Patch Changes

- 0475738: The routes of the database, auth, billing and image handles no longer send the text of a server failure to the browser. From status 500 up the answer is "Something went wrong on our side. Try again in a moment." with the status and code, and the error itself goes to the server log with the package's name in front. Below 500 the message and code are the ones that were thrown.

  A request body that isn't valid JSON is a 400 (`invalid_json`, "The request couldn't be read.") in the auth, billing and database routes. In auth it was a 500.

  `@delightstack/utilities` exports what they use: `publicError(error, context)` for the answer and the log, `readJson(request)` for the body, and `SERVER_ERROR_MESSAGE`.

- Updated dependencies [91e6bbe]
- Updated dependencies [0475738]
  - @delightstack/utilities@1.7.0

## 1.9.0

### Minor Changes

- 3980ccd: A failed OAuth callback can go to a page of the app. Set `oauth_error_redirect` in the auth config: it gets the error's code (`oauth/cancelled` when the person pressed Cancel at the provider, `oauth/invalid_state`, `oauth_account_conflict`), whether the flow was signing in or linking, and where it was headed. Without it, the callback still answers with the error as JSON.

  A sign-in code or link sent to the address of a provider account opens that account. Before, someone who signed up with Google and later asked for a code at the same address was told there was no account, and signing up again made a second one. Signing up with such an address, or adding it to another account, now answers "Email is already in use".

  `GET /signin/:vendor?signup=false` signs in to an account that exists and never makes one: a provider account nobody has fails with `oauth/no_account`.

  A passkey no longer ties an account to an address. Its sign-in row kept the address the account had when it was added, so once that address was removed, signing in with a provider account at it still opened the account, and nobody could sign up with it. Provider sign-ins and sign-ups now skip passkey rows, and removing an address moves the account's passkeys to one that is left.

  Removing a sign-in method within a day of adding another has the code `signin_method_added_recently`.

## 1.8.1

### Patch Changes

- 128a9cb: An app can be rolled back to an earlier release after its login database was upgraded. From this version on, the auth server starts on a newer database as it is instead of failing.

## 1.8.0

### Minor Changes

- d3b9134: Changing a password asks for the current one. `PATCH /password` takes `current_password`, and `auth.password.change(password, current_password)` sends it. Missing or wrong answers 400 with `current_password_required` or `current_password_wrong`, and repeated attempts are rate limited. The sign-in-again-after-24-hours rule now applies only to accounts that have no password yet.

  Breaking: `updateSignInMethodPassword` needs `{ current_password }` when the account has a password. Removed the deprecated `session.expires_in` option.

### Patch Changes

- Updated dependencies [b483666]
  - @delightstack/utilities@1.6.0

## 1.7.4

### Patch Changes

- 2d3fc7d: Depend on other delightstack packages by caret range instead of an exact version, so an app gets one copy of each (one `DelightError` class, so `instanceof` checks work across packages).
- 91cf8f5: - An org's owner can't be removed from it or lose its admin permission until ownership moves to someone else. Before, any admin could remove the owner, who then had no way back in.
  - Signed preference and org-state cookies are bound to their cookie name, so a value signed for one never verifies as another. Before, a user could copy their own preferences cookie (whose keys they choose) into an org's state cookie and give the org any `billing_*` value, such as a paid plan. `signState` and `verifyState` now take the cookie name. Cookies written by earlier versions no longer verify, so each user's cookie-held preferences reset once.
  - An OAuth sign-in only trusts the account's email when the vendor explicitly says it is verified (`email_verified`, `verified_email`, or Discord's `verified`). Before, a missing claim counted as verified, so a Microsoft or GitHub account with an unproven address could sign in to an existing account with that address. A vendor that never sends the claim (GitHub's `/user`) now fails sign-in with `oauth/no_account_email`.
  - The auth database has indexes for its lookups and for each cascading foreign key. An email lookup over 200,000 sign-ins drops from about 5.6 ms to 0.003 ms.
  - New `onOrgMemberChanged` hook, fired when the auth routes change a member's permissions or remove them (`permission: 0`). A session token keeps the old permissions until it refreshes, so use it to close what still holds them, such as the org's websocket connections (`closeUser`).
  - Revoking one of your other sessions (`DELETE /session/:id`) now fires `onSignOut` for that session, like signing out does.
- Updated dependencies [a3b6364]
- Updated dependencies [22e5232]
  - @delightstack/utilities@1.5.0

## 1.7.3

### Patch Changes

- Updated dependencies [6bfd061]
  - @delightstack/utilities@1.4.1

## 1.7.2

### Patch Changes

- 5d54d62: The signed OAuth state is UTF-8 encoded like the session claims, so a Google sign-in whose redirect or sign-up name holds text outside Latin-1 no longer fails. `safeRedirect` refuses control characters and backslashes anywhere in the path, and returns the path the way a browser would resolve it on the same origin (non-ASCII percent-encoded, so it fits in a Location header).

## 1.7.1

### Patch Changes

- e2ee2d7: Session JWTs now encode their claims as UTF-8 before base64url. Previously a user name outside Latin-1 (e.g. "Łucja", "Nguyễn", CJK, emoji) made sign-up and name changes fail with "btoa() can only operate on characters in the Latin1 range". Decoding still accepts tokens minted by older versions.

## 1.7.0

### Minor Changes

- 04ea037: Close authorization and account-takeover holes in the auth routes and the `AuthDatabaseServer` Durable Object.

  - OAuth sign-in and connect flows are bound to the browser that started them: a 10-minute `auth-oauth-state` cookie holds a nonce that must match the signed `state`, and `state` is now required (400 without it). A callback only links a provider account to the signed-in user who started that linking flow. Flows started before this release fail once. The cookie follows `cookies.path` and `cookies.secure`, so OAuth works on a plain-http dev origin.
  - `/oauth/application/:id` (get, update, delete, secrets) answers 404 to anyone who isn't one of the application's admins. `updateOauthApplication`, `deleteOauthApplication`, `createOauthApplicationSecret` and `deleteOauthApplicationSecret` now take the caller's `user_id` as their last argument; `getOauthApplication` takes it optionally. The consent data from `GET /oauth/authorize` no longer lists client secrets.
  - An `invitation_id` on any sign-in or sign-up is checked like `acceptInvitation`: not expired, redemptions left, a live org, and, for an email-bound invitation, an address the user has verified (or just proved). Redemptions are logged, existing members are left unchanged, and an invalid invitation no longer fails the sign-in. The JSON response of a sign-in or sign-up sent an `invitation_id` carries `invitation_redeemed`; on `false`, call `POST /invitation/:id/accept` once the address is verified. `acceptInvitation` only matches verified addresses.
  - An unverified account that signs in by emailed link or code loses a password set before verification. More generally, the first time an account's address is proven by an emailed link or code or a password reset, its unproven password, passkeys, other unconfirmed sign-in methods and sessions are removed.
  - Password change and reset sign out all of the user's other sessions; deleting an account revokes all of its sessions.
  - `refreshSession` only refreshes `auth` sessions, and the handle only tries to refresh expired `auth` tokens.
  - `DELETE /session/:id` and `DELETE /oauth/account/:id` only act on the caller's own session or account (404 otherwise). `revokeSession` and `disconnectOauthAccount` take an optional owner `user_id`.
  - `GET /invitation` needs an org admin.
  - `POST /password/reset` answers 204 whether or not the address has an account; `createPasswordResetToken` returns `null` for an unknown address.
  - `PATCH /org/:id/state` refuses `customer_id`, `billing_*` keys and the new `org_state_protected_keys` config option (403, `org_state_key_protected`).
  - New `locals.is_org_admin`: the admin permission bit from the session token. Unlike the org routes it doesn't count ownership, so an owner whose admin bit was removed reads `false`. It is `undefined` when `org_admin_permission` is not one of the configured `permissions`.
  - `updateUserPermission` no longer adds members: it only changes an existing membership (404 otherwise). Server code that added members with it (seed scripts, SSO auto-join) should call the new `addOrgUser(org_id, user_id, permission)` instead (409 if already a member; no HTTP route). Org and user names are capped at 100 characters, and `permission` values must be non-negative integers.
  - Error responses keep an explicit `code` instead of replacing it with one guessed from the message.
  - The Durable Object's `POST /rpc` dev bridge needs `DEV=true`: it answers only when the worker's `DEV` var is `true` or `"true"`.
  - Rate limits key IPv6 clients by their /64, give requests without an address their own bucket, and sweep stale buckets at most once a minute.

### Patch Changes

- Updated dependencies [6e97deb]
  - @delightstack/utilities@1.4.0

## 1.6.2

### Patch Changes

- 10dc66d: The auth handle no longer fails a request when `getClientAddress()` throws, as it does in `vite dev` once the client has hung up and during prerendering; `meta.ip_address` is left unset instead.

## 1.6.1

### Patch Changes

- Updated dependencies [9c89d53]
  - @delightstack/utilities@1.3.3

## 1.6.0

### Minor Changes

- 43fb685: OAuth providers can be connect-only, and an `email_verified: "FALSE"` claim no longer counts as verified (security fix).

  - **`sign_in: false` on an OAuth provider.** Every provider in `oauth` used to be a sign-in method as well as a connect target, so a provider configured only to link an API (a CRM, say) also answered `GET /signin/:vendor` and its callback, and could sign people in. With `sign_in: false`, both sign-in routes answer 404 as if the provider weren't configured, while `/oauth/:vendor` and its callback keep connecting accounts. The default is `true`, so existing configs behave as before.
  - **Unknown providers on the sign-in routes answer 404** (they answered 400), the same as a `sign_in: false` provider, so a caller can't tell the two apart.
  - **`email_verified` / `verified_email` are read case-insensitively.** Only the exact string `'false'` counted as unverified, so a vendor sending `"FALSE"` had its email treated as verified, and signing in linked the login to whichever existing user had that email. `false`, or the string `"false"` in any casing and with surrounding whitespace, now means unverified. A missing claim still counts as verified.

## 1.5.3

### Patch Changes

- 26b17e9: Signing out no longer fails with "Expected exactly one result from SQL query" when the session row is already gone (revoked from another device, or by a password change, while the browser's JWT is still valid). `revokeSession` is now idempotent.

## 1.5.2

### Patch Changes

- ab07dbb: Linking an OAuth account that's already linked to the same user now signs in with it instead of failing with "already connected to another user". Providers often hand back the account the browser is already signed into, which is the one already linked. The sign-in route also passes `?prompt=select_account` (or `consent` / `login`) through to the provider, so a "link another account" button can show the account chooser.

## 1.5.1

### Patch Changes

- 8cd1437: `event.locals.auth` is lazy again. The handle copied its locals with `Object.assign`, which invokes the `auth` getter, so the auth server was built on every request whether or not anything used it. On a prerenderable route under `vite dev`, adapter-cloudflare's stand-in env throws on any binding access, so that eager build turned every prerendered page into a 500 (`Cannot access platform.env.AUTH in a prerenderable route`). The locals are now defined with their property descriptors, so the getter only runs when something reads `locals.auth`.
- Updated dependencies [0964acc]
  - @delightstack/utilities@1.3.2

## 1.5.0

### Minor Changes

- 4f9b927: Linked sign-in methods that hold up:

  - **Add another email to an account.** New routes: `POST /user/signin-method/email` and `POST /user/signin-method/email/confirm`. On the client: `user.addEmailSignInMethod(email, password?)` and `user.confirmEmailSignInMethod(code)`. Pass a password and the new address signs in with it once confirmed; without one, it signs in with a one-time code until a password is set. A one-time code goes to the new address, and the address becomes a verified email sign-in only when that code comes back. Until then nothing is written to `user_auth`, so an unconfirmed address can't block anyone's sign-up or be used to sign in.
  - **Removing a sign-in method checks its owner (security fix).** `DELETE /user/signin-method/:id` removed any user's method by id. It now answers 404 for a method that isn't the caller's, and refuses the method the current session signed in with. `revokeSignInMethod(id, owner_user_id)` also signs out every session that used the removed method.
  - **Passkeys no longer break password and code sign-in.** A passkey's `user_auth` row carries the account's email, so looking an address up by email could land on the passkey's row instead of the password's. Email lookups now skip passkey and OAuth rows.
  - **An OAuth sign-in claims an unconfirmed email sign-up instead of duplicating it.** It previously made a second, empty account. When the account's sign-ins were never confirmed, its unproven credentials (password, unconfirmed passkeys, sessions) are wiped as it's claimed, so registering someone else's address first gets an attacker nothing.
  - **Sign-in code requests for an unknown address now answer 204** without sending anything. They used to fail with a 500, which told a caller who has an account.
  - **Password reset works for any email sign-in, not only one that already has a password.** A reset is how an address that signs in by code, or was added later, gets its first password.

## 1.4.3

### Patch Changes

- Updated dependencies [8a84565]
  - @delightstack/utilities@1.3.1

## 1.4.2

### Patch Changes

- Updated dependencies [3112675]
  - @delightstack/utilities@1.3.0

## 1.4.1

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
  - @delightstack/utilities@1.2.2

## 1.4.0

### Minor Changes

- 08a8d8d: The session cookie now survives a browser restart. It was serialized with no `Max-Age`, which made it a browser-session cookie: closing the browser dropped it and signed the user out every time. Session, preference and org-state cookies now carry `Max-Age` from the new `session.max_age` config (default 400 days, the browser cap). The cookie is re-issued on every JWT refresh, so the window rolls with use.

  The server side matches: `AuthDatabaseServer` keeps an idle session refreshable for the new `session_max_age` option (default 400 days, was a hard-coded 30), and `session_expires_in` sets the JWT lifetime (default 1 hour, unchanged). Keep `session.max_age` and `session_max_age` in step.

  `session.expires_in` on the auth config is deprecated: nothing ever read it. Set `session_expires_in` on the `AuthDatabaseServer` options instead.

## 1.3.0

### Minor Changes

- 4fa3f4f: Session tokens carry the user's profile image as an optional `image` claim, and `locals.user.image` exposes it, so apps can draw an avatar without looking the user up. The claim is read from `user.image` whenever a session is issued or refreshed. `updateUser` can now remove an image: pass `image: null` (or `''`), which used to leave the old image in place.

## 1.2.3

### Patch Changes

- d48d556: In dev, `createAuthHandle` trusts a proxy's `X-Forwarded-Proto: https` and upgrades `event.url` to https. Behind a TLS-terminating proxy (Caddy → Vite over http) the browser's https `Origin` no longer fails the CSRF check, and OAuth callback URLs, email links and passkey origins come out as https. Production is unchanged.

## 1.2.2

### Patch Changes

- Updated dependencies [2721e99]
  - @delightstack/utilities@1.2.1

## 1.2.1

### Patch Changes

- Updated dependencies [a3e0a38]
  - @delightstack/utilities@1.2.0

## 1.2.0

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

- Updated dependencies [d86752e]
  - @delightstack/utilities@1.1.0

## 1.1.4

### Patch Changes

- Updated dependencies [2562f06]
  - @delightstack/database@1.1.0

## 1.1.3

### Patch Changes

- Updated dependencies [2336fca]
  - @delightstack/database@1.0.4

## 1.1.2

### Patch Changes

- Updated dependencies [ed3a41e]
  - @delightstack/database@1.0.3

## 1.1.1

### Patch Changes

- Updated dependencies [3450337]
  - @delightstack/database@1.0.2

## 1.1.0

### Minor Changes

- c3643b5: Security hardening for org invitations, membership tokens, and token sources:

  - **Invitation routes now require org admin.** `POST /invitation` previously only required membership, so any member could mint an invitation with any permission bits (including admin) and escalate through a second account. `PATCH`/`DELETE /invitation/:id` additionally verify the invitation belongs to the caller's active org — they were unscoped primary-key operations, allowing cross-org escalation and deletion.
  - **`requireOrgAdmin` recognizes owners without a membership token.** Ownership is checked before membership, so an org owner passes admin checks even when their session token carries no permission bits for the org (e.g. immediately after `createOrg` with a misconfigured `org_admin_permission`).
  - **The only-admin removal guard uses the configured `orgAdminPermission`.** It previously matched the hardcoded name `'org:write'`, which silently disabled the "cannot remove the only admin" protection for every app with its own permission set.
  - **Permission-0 rows are excluded from session tokens and org resolution.** `createSessionToken` no longer encodes `org_user` rows with no permission bits, and `defaultResolveOrgId` ignores such tokens — a lingering zero-permission row can no longer resolve an org or pass membership checks.
  - **The `?auth=` query-parameter JWT source is now opt-in** via the new `allow_query_token` config flag (default `false`). URLs leak into Referer headers, browser history, and server logs, so a query-string token source must be a deliberate choice.

  Migration notes: apps that let non-admin members create invitations must now grant those members the admin permission or create invitations server-side. Apps relying on `?auth=` must set `allow_query_token: true`. Ensure `org_admin_permission` (handler config) and `orgAdminPermission` (Durable Object options) name a real entry in your `permissions` array — with the old default `'org:admin'` unmatched, org creators started with zero permission bits and only owners passed admin checks.

## 1.0.3

### Patch Changes

- 58e3108: Fix preference and org-state writes being silently dropped on auth routes. `PATCH /preference` and `PATCH /org/:id/state` answered `200` with the merged data, but the cookie never reached the browser: SvelteKit only attaches `event.cookies` to responses that go through `resolve()`, and auth routes return their own `Response` — only the session cookie was being serialized by hand. So `auth.setPreferences()` looked like it worked and then read back empty on the next request, taking anything built on it (first-run hints, dark mode, cached org data) with it. Both cookies (and the org-state deletions on sign-out) are now serialized onto the response alongside the session cookie.
- 12b9dfd: Close an open redirect in the sign-in routes. The `?redirect=` parameter was passed through to the browser's `Location` untouched, so `/api/auth/signin/google?redirect=//evil.example.com` sent users to another origin the moment they finished signing in — on the app's own domain, with a real session, which is exactly the shape a phishing link wants. The parameter is now narrowed to a same-site path (absolute URLs, protocol-relative `//host`, and `/\host` all fall back to `/`) both when the state is signed and again when the callback consumes it.

## 1.0.2

### Patch Changes

- 7252eb4: Fix OAuth sign-in leaving the browser signed out. The handler only set the session cookie when a route returned a JSON body containing `jwt`, but the OAuth callback finishes with a redirect — so the session it had just created was thrown away and the user landed back on the app unauthenticated. Route handlers now get an `applySession(jwt, decoded_jwt)` callback (session cookie + saved-preferences restore, the same path the JSON responses take) and the OAuth callback calls it before redirecting.

## 1.0.1

### Patch Changes

- 2d631f4: Security fixes: `decodeJwt` now verifies the key id and signature **before** checking expiry, so a forged token can no longer reach the session-refresh path (which trusts the token's `jti`) by claiming to be expired. The OAuth token exchange (`POST /oauth/token`) now authenticates the client — `client_secret` is verified and the auth code / refresh token must have been issued to the requesting `client_id`. Password reset and password change now properly `await` `checkPasswordStrength`, so weak or breached passwords are rejected again instead of the check being silently detached.
- 1faece7: Fix OAuth sign-in, which could never succeed: the callback exchanged the auth code for a token but never resolved _whose_ account it was, so `signInWithOauth` always threw `Oauth account does not have an email` (and `vendor_id` was always an empty string, which would have collided every account onto one row).

  `getOauthToken()` now resolves the account on the initial code exchange — reading the OpenID Connect `id_token` the vendor returns alongside the access token (Google, Microsoft, Apple, …), and falling back to a new optional `user_info_url` on the provider config for vendors that don't issue one (e.g. GitHub). The resolver is also exported as `getOauthAccount()`. Emails the vendor explicitly marks unverified are discarded rather than trusted, and `signInWithOauth` now rejects a token with no `vendor_id` instead of storing a blank one.

- Updated dependencies [4652846]
- Updated dependencies [16f9b7f]
- Updated dependencies [0c92f48]
  - @delightstack/database@1.0.1
  - @delightstack/utilities@1.0.1

## 1.0.0

### Major Changes

- 8420739: First stable release (1.0.0). Adds passkeys, one-time email codes, and organization route authorization.

  - **Passkeys (WebAuthn):** register, list, rename, and remove passkeys, plus passwordless sign-in with discoverable credentials. Uses server-stored single-use challenges (5-minute TTL, consumed before verification to prevent replay), signature-counter clone detection, and per-IP rate limits. New optional `passkeys` config (`rp_id` / `rp_name` / `origins`) — zero-config by default, derived from the request origin. Client: `auth.signIn.passkey({ autofill? })` and `auth.passkey.register/list/rename/remove/isSupported`.
  - **One-time email codes:** sign-in and verification emails can carry a 6-character code alongside (or instead of) the magic link, controlled by the new `email.link` / `email.code` config flags. Codes are cryptographically random, stored as salted hashes, single-use, and capped at 5 guesses per code with per-IP rate limiting. New routes `POST /signin/email/code` and `POST /email/verify/code`; client `auth.signIn.emailCode()` and `auth.email.confirmWithCode()`.
  - **Organization authorization (behavior change):** org routes are now access-controlled. Previously any signed-in user could rename or delete any organization, manage its members, or take ownership by id. Renaming and member management now require the new `org_admin_permission` (default `org:admin`; the owner always qualifies); deleting and ownership transfer require the current owner; listing members requires membership; members may always remove themselves. Adds the `auth.transferOrgOwnership()` client helper.

  Adds new `Passkey` types and `passkey_*` / `invalid_code` error codes. The `user_passkey` and `webauthn_challenge` tables and the `user_session.code_hash` / `code_attempts` columns are created automatically by the schema migrations on the next Durable Object upgrade.

### Patch Changes

- Updated dependencies [8420739]
  - @delightstack/database@1.0.0
  - @delightstack/utilities@1.0.0
