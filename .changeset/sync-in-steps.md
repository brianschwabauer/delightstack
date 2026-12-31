---
'@delightstack/database': patch
---

The first copy of a large table is written to the browser in short steps instead of one long one. Closing the tab in the middle no longer makes the next open wait (about 10 seconds with 3,000 long stories), and the copy goes on where it stopped instead of starting over. Reads no longer wait behind it either.
