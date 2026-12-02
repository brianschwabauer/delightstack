---
'@delightstack/auth': minor
---

Close authorization and account-takeover holes in the auth routes and the `AuthDatabaseServer` Durable Object.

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
