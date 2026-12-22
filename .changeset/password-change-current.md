---
'@delightstack/auth': minor
---

Changing a password asks for the current one. `PATCH /password` takes `current_password`, and `auth.password.change(password, current_password)` sends it. Missing or wrong answers 400 with `current_password_required` or `current_password_wrong`, and repeated attempts are rate limited. The sign-in-again-after-24-hours rule now applies only to accounts that have no password yet.

Breaking: `updateSignInMethodPassword` needs `{ current_password }` when the account has a password. Removed the deprecated `session.expires_in` option.
