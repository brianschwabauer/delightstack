# @delightstack/utilities

Framework-agnostic TypeScript utilities shared across the [Delightstack](https://thedelight.co)
packages — the `DelightError` error class, ID and sort key generation, reactive helpers,
attachments, and DOM utilities.

## Install

```bash
pnpm add @delightstack/utilities
```

The reactive helpers and attachments use Svelte 5, and the package's single entry point re-exports
them, so `svelte` (5.36 or later) is a required peer dependency.

## Error handling

`DelightError` is the single operational error class used by every Delightstack package.

```ts
import { DelightError } from '@delightstack/utilities';

throw DelightError.badRequest('Invalid input'); // 400
throw DelightError.unauthorized('Not authenticated'); // 401
throw DelightError.notFound('Resource not found'); // 404

// Full options
throw new DelightError({ message: 'Boom', status: 500, code: 'INTERNAL_ERROR' });

// Normalize unknowns + serialize
const err = DelightError.from(unknown);
return err.toResponse(); // → Response
```

For routes that answer a browser:

- `publicError(error, context)` returns the error that is safe to send. Below 500 it is the error
  itself. From 500 up the original is logged as `[context]` and the result keeps only its status and
  code, with the message `SERVER_ERROR_MESSAGE` ("Something went wrong on our side. Try again in a
  moment."). The handles in the auth, database, images and stripe packages answer with it.
- `readJson(request)` reads a JSON body and throws a 400 (`invalid_json`) when it can't be parsed.

```ts
try {
	const body = await readJson(request);
	return Response.json(await save(body));
} catch (error) {
	return publicError(error, 'my-app').toResponse();
}
```

## IDs

`generateTimestampID()` returns a lexicographically sortable, URL-safe, alphanumeric ID modeled
after Firebase push IDs. The first 8 characters are the current timestamp in base62; the rest is
random.

```ts
import { generateTimestampID } from '@delightstack/utilities';

generateTimestampID(); // '0VSfwqYWk3PGsGvtC6eW' — 20 chars (8 time + 12 random)
generateTimestampID({ length: 14 }); // '0VSfwqYWk3PGsG'       — 8 time + 6 random
```

Because the timestamp prefix is always 8 characters, IDs of different lengths still sort
chronologically against each other. Within one process an ID never sorts before one generated
earlier: when many IDs are made in the same millisecond (or Cloudflare's frozen request clock
reports the same time), each takes the previous timestamp + 1, so the prefix can run slightly
ahead of the clock until the burst ends. The random part, like `generateID()`, comes from
`crypto.getRandomValues` with unbiased (rejection-sampled) character selection. Shortening an ID only trades away collision resistance: 12
random base62 characters is roughly UUID-strength, 6 is not. `length` must be an integer of at
least 10 — anything else throws a `DelightError` (400, `INVALID_ID_LENGTH`).

## Sort keys (fractional indexing)

`generateSortKey(before, after)` returns a string that sorts strictly between its two neighbors.
It's how you keep an ordered list without an integer `position` column: moving one row writes one
row, instead of renumbering everything after it.

```ts
import { generateSortKey } from '@delightstack/utilities';

generateSortKey(); // 'a0'  — the first item in an empty list
generateSortKey('a0'); // 'a1'  — append after the last item
generateSortKey(null, 'a0'); // 'Zz'  — prepend before the first item
generateSortKey('a0', 'a1'); // 'a0V' — insert between two items
```

Keys are compared with ordinary string comparison, so they can live in a plain text column and be
sorted by the database:

```sql
SELECT * FROM item WHERE list_id = ?1 ORDER BY sort_key;
```

Both arguments are optional and accept `null`/`undefined` for "nothing on that side". Passing keys
that are equal or out of order throws a `DelightError` (400, `INVALID_SORT_KEY_RANGE`), and passing
a string that isn't a well-formed key throws `INVALID_SORT_KEY`.

### The algorithm

A key is an **integer part** followed by an optional **fraction**, both written in base62 with the
digits `0-9A-Za-z` — chosen because that alphabet is already in ascending ASCII order, so digit
order and string order agree.

The integer part's first character is a magnitude marker that encodes how many digits follow:
`a`–`z` mean 1–26 positive digits, `Z`–`A` mean 1–26 negative digits. That's what makes the integer
part self-delimiting *and* correctly ordered under string comparison — `Zz` (−1) sorts before `a0`
(0), which sorts before `b00`, which sorts before `c000`.

- **Appending or prepending** increments/decrements the integer part. No fraction is involved, so
  keys stay short: 62 appends fit in 2 characters, 3,844 in 3, 238,328 in 4.
- **Inserting between two keys** with the same integer part appends a fraction that is the midpoint
  of the two fractions. The midpoint is computed digit by digit: shared leading digits are copied
  through, and at the first differing digit the halfway digit is taken. If the two digits are
  adjacent, the algorithm descends one digit deeper. The fraction never ends in a `0` digit, since
  a trailing zero would let two different strings represent the same position and break string
  comparison.

Repeatedly inserting *at the same spot* is the pathological case for every fractional indexing
scheme — each insert has to fit in half the remaining gap, so keys grow by one character per
log₂(62) ≈ 5.95 insertions. In the test suite: 10,000 sequential appends and 10,000 sequential
prepends both stay at 4 characters, 10,000 insertions at random positions reach 7, and 10,000
insertions at the *same* midpoint reach 1,669. If a list is expected to see sustained hammering at
one position, periodically rebalancing it (regenerating evenly spaced keys) is the escape hatch.

The keys are deterministic — two clients inserting into the same gap generate the *same* key. That
is fine when a unique constraint or a tiebreaker (such as the row ID) settles the collision, but if
you need concurrent inserts to land in a stable distinct order, append your own jitter or fall back
to comparing IDs.

## Formatting

```ts
import { formatDate, relativeTime, formatBytes, plural } from '@delightstack/utilities';

formatDate(invoice.due_at); // 'Nov 3, 2026'
formatDate('2026-11-03', { month: 'long', day: 'numeric' }); // 'November 3', in every time zone
relativeTime(message.sent_at); // 'just now', '5 minutes ago', 'yesterday', then the date
relativeTime(message.sent_at, { style: 'narrow' }); // '5m ago'
formatDuration(8_040_000); // '2h 14m', or '2:14:00' with { clock: true }
formatBytes(1_572_864); // '1.5 MB'
formatMoney(19.5); // '$19.50'; whole amounts drop the cents
plural(3, 'file'); // '3 files'
```

`nowDate()` is a reactive date for keeping relative times fresh: `relativeTime(at, { now })`.
Also here: `slugify`, `clamp`, `escapeHtml`.

## Drag to reorder

```svelte
<ul {@attach sortable({ handle: '.grip', onsort: ({ from, to }) => move(from, to) })}>
	{#each items as item (item.id)}<li>…</li>{/each}
</ul>
```

Works for lists of uneven rows, rows of tiles and grids. Style the lifted item with
`[data-dragging]`. It never moves elements itself: change your data in `onsort`.

A finger drags by the `handle` at once; without a `handle` it holds an item for a moment first,
so a swipe still scrolls.

## Documentation

Full docs: <https://docs.thedelight.co>

## License

MIT © Brian Schwabauer
