---
'@delightstack/auth': patch
---

- An org's owner can't be removed from it or lose its admin permission until ownership moves to someone else. Before, any admin could remove the owner, who then had no way back in.
- Signed preference and org-state cookies are bound to their cookie name, so a value signed for one never verifies as another. Before, a user could copy their own preferences cookie (whose keys they choose) into an org's state cookie and give the org any `billing_*` value, such as a paid plan. `signState` and `verifyState` now take the cookie name. Cookies written by earlier versions no longer verify, so each user's cookie-held preferences reset once.
- An OAuth sign-in only trusts the account's email when the vendor explicitly says it is verified (`email_verified`, `verified_email`, or Discord's `verified`). Before, a missing claim counted as verified, so a Microsoft or GitHub account with an unproven address could sign in to an existing account with that address. A vendor that never sends the claim (GitHub's `/user`) now fails sign-in with `oauth/no_account_email`.
- The auth database has indexes for its lookups and for each cascading foreign key. An email lookup over 200,000 sign-ins drops from about 5.6 ms to 0.003 ms.
- New `onOrgMemberChanged` hook, fired when the auth routes change a member's permissions or remove them (`permission: 0`). A session token keeps the old permissions until it refreshes, so use it to close what still holds them, such as the org's websocket connections (`closeUser`).
- Revoking one of your other sessions (`DELETE /session/:id`) now fires `onSignOut` for that session, like signing out does.
