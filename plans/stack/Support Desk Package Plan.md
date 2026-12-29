# @delightstack/support — Design Spec

Status: not started

## Why

Two apps run the same support system as separate copies:

| | aquillity | markable.page |
|---|---|---|
| Lines (support code and tests) | about 5,900 | about 7,400 |
| SupportDB Durable Object | `apps/worker/src/support-db.ts`, 2,281 lines | `apps/web/server/src/support-db.ts`, 1,686 lines |
| Origin | the original | ported from aquillity on 2026-11-24 (markable plan 22) |

With formatting normalized, 1,215 of SupportDB's lines are identical between
the two. A fix or feature in one now has to be ported by hand to the other, and
the copies have already drifted. A third app that wants support would make a
third copy.

## What the system does today

Both apps:
- **In-app chat:** a help button and panel; conversations with messages and
  attachments (R2); unread state; customers can resolve their own conversations.
- **Staff dashboard** at `/admin`: inbox, conversation view with replies,
  internal notes and status, customer profile panel, staff list.
- **Two-way email:**
  - staff get notified of new messages;
  - customers get replies with a per-conversation `Reply-To`
    (`support+{id}@domain`);
  - inbound mail is threaded back into its conversation, and unfiled mail is
    forwarded.
- **Live updates** over the websocket Durable Object: SupportDB tells a room
  "conversation X changed" (ids only) and the clients refetch. Polling runs
  only while the socket is down.
- **Session replay** with rrweb: chunks in R2 with a retention window, and a
  player in `/admin`.
- **Notification alarm:** batches staff and customer emails.

Only in aquillity:
- announcements;
- staff "view as customer", with staff API tokens and an access log;
- demo leads.

Only in markable:
- **guest chat:** a cookie id plus a typed email, with conversations adopted
  on sign-in;
- per-IP and per-guest rate limits on guest messages;
- replay masking for the editor canvas;
- gift import and claim, which is markable's business and stays in the app.

Email differs too: aquillity sends Svelte templates through Cloudflare's Email
Sending REST API, and markable sends TypeScript renderers through the
`send_email` binding.

## Package shape

```
packages/support/
  src/
    worker/     SupportServer Durable Object (extends SqlDatabase), schema migrations,
                notification alarm, inbound email parsing and threading
    server/     createSupportHandle(): the /api/support/** and /api/support/admin/** routes,
                attachment upload and read, replay upload, websocket room joins
    components/ HelpButton, HelpPanel, Inbox, ConversationView, CustomerPanel, StaffList,
                ReplayPlayer (built from @delightstack/components)
    client/     support store (fetch, live updates, polling fallback), replay recorder
    shared/     types (Conversation, Message, Attachment, Replay, Staff, events), room names
```

### App-specific parts come in through config

```ts
createSupportHandle({
  getSupportServer: (event) => getStub(env.SUPPORT, 'support'),
  identity: (event) => ({ kind: 'user', user_id, name, email }) | ({ kind: 'guest', ... }) | null,
  guests?: { enabled: true, rate_limit: ... },   // markable on, aquillity off
  isStaff: (event) => boolean,                    // see open question 1
  profile?: (customer) => Promise<ProfileSection[]>,  // the customer panel's app data
  email: { from, reply_domain, forward_unfiled_to, send },  // see open question 2
  replay?: { bucket, retention_days, mask_selectors, block_selectors },
  websocket?: { getRoom },
});
```

- The Durable Object's class name and binding stay the app's own. An app
  exports `export { SupportServer as SupportDB }`, so existing data stays where
  it is.
- Announcements and "view as customer" are left out of v1 (see open question 3).

## Merging the two copies

The schema is the riskiest part, since both apps have live data.
1. Diff both apps' migrations and write the package's schema as the union.
   Then write each app's path onto it as idempotent migrations that are safe
   to run on either app's current schema.
2. Start from markable's copy. It's newer and has guests, websocket rooms and
   masking. Fold in aquillity's behavior that markable dropped, test by test:
   aquillity's `support-db.test.ts` (846 lines) and markable's (683 lines) both
   run against the package.
3. Move markable first, since it's the smaller and newer copy. Then aquillity,
   after the union migration has run on a copy of its production data.

## Checklist

1. Shared types and SupportServer with the union schema; port both test suites.
2. Inbound email parsing and threading (both apps' `support-email.ts` and tests).
3. `createSupportHandle` routes, attachments, replay upload, websocket joins.
4. Components and client store; replay recorder and player.
5. Docs page and an example-app integration.
6. Migrate markable, then aquillity (separate repos, separate approval, version bumps).

## Difficulty

7/10. It merges two live copies that have drifted, and both apps' support data
has to migrate in place without loss.

## Open questions

1. **Who is staff.** Both apps keep a staff list as data in SupportDB, seeded
   from a `STAFF_EMAILS` secret and managed in `/admin/staff`. The admin panel
   plan says superadmins are config, never data, so the panel can't mint more.
   Should support staff follow the admin plan, keep its own list, or should
   both use one source?
2. **Email.** Send through `@delightstack/email` once it exists (and build email
   first), or ship with a `send` callback and switch later? The inbound side
   (parsing, threading) has no home in the email plan, which is send-only.
3. **aquillity-only features.** Should announcements and "view as customer" be
   in the package, or stay in aquillity? "View as customer" overlaps the admin
   plan's impersonation.
4. **rrweb.** Session replay needs it, and a rewrite isn't practical. Keep it
   as an optional peer of the package, loaded only where replay is on?
