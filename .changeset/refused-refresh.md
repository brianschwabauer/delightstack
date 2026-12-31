---
'@delightstack/auth': patch
---

A session that ended elsewhere no longer sends its browser in circles. When `POST /session/refresh` refuses a session (404: it is gone, 401: its account is), the answer now clears the session cookie, even when its token hasn't expired yet. Before, that token went on reading as signed in, so an app that sends the person to its sign-in page in `onRefreshFailed` was sent straight back.

`onRefreshFailed` is now called only for those two answers. A 429 or any other error is retried like a 5xx, and a refresh that couldn't reach the session answers 503 instead of 401.
