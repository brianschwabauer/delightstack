---
'@delightstack/utilities': minor
'@delightstack/database': patch
'@delightstack/auth': patch
'@delightstack/stripe': patch
'@delightstack/images': patch
---

The routes of the database, auth, billing and image handles no longer send the text of a server failure to the browser. From status 500 up the answer is "Something went wrong on our side. Try again in a moment." with the status and code, and the error itself goes to the server log with the package's name in front. Below 500 the message and code are the ones that were thrown.

A request body that isn't valid JSON is a 400 (`invalid_json`, "The request couldn't be read.") in the auth, billing and database routes. In auth it was a 500.

`@delightstack/utilities` exports what they use: `publicError(error, context)` for the answer and the log, `readJson(request)` for the body, and `SERVER_ERROR_MESSAGE`.
