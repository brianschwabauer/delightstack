---
'@delightstack/auth': minor
---

A failed OAuth callback can go to a page of the app. Set `oauth_error_redirect` in the auth config: it gets the error's code (`oauth/cancelled` when the person pressed Cancel at the provider, `oauth/invalid_state`, `oauth_account_conflict`), whether the flow was signing in or linking, and where it was headed. Without it, the callback still answers with the error as JSON.

A sign-in code or link sent to the address of a provider account opens that account. Before, someone who signed up with Google and later asked for a code at the same address was told there was no account, and signing up again made a second one. Signing up with such an address, or adding it to another account, now answers "Email is already in use".

`GET /signin/:vendor?signup=false` signs in to an account that exists and never makes one: a provider account nobody has fails with `oauth/no_account`.

A passkey no longer ties an account to an address. Its sign-in row kept the address the account had when it was added, so once that address was removed, signing in with a provider account at it still opened the account, and nobody could sign up with it. Provider sign-ins and sign-ups now skip passkey rows, and removing an address moves the account's passkeys to one that is left.

Removing a sign-in method within a day of adding another has the code `signin_method_added_recently`.
