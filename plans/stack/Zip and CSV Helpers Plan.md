# Zip and CSV helpers (utilities) — Design Spec

Status: not started

## Why

Apps have written four zip writers, one zip reader and two CSV parsers, and
Table has its own CSV writer:

| File | Lines | What it does |
|---|---|---|
| foreverfamily `src/lib/zip.ts` | 295 | Streaming store-only writer. Data descriptors and Zip64, so multi-GB archives work. |
| aquillity `src/lib/server/zip.ts` | 227 | Store-only writer from an async iterable, one entry in memory at a time. No Zip64 (asserts the 65,535-entry and 4 GiB limits). Has `zipSafeName`. |
| delightwrite `src/lib/zip.ts` | 829 | Reader over a random-access source (R2 range reads), and a writer with deflate via `CompressionStream`. Fixed mtime, for reproducible archives. |
| showandtour.com `src/lib/demo/zip.ts` | 153 | Small store-only `buildZip(entries) → Blob` for browser downloads |
| aquillity `src/lib/csv.ts` | 181 | RFC 4180 parser plus the contact-import column mapping (app-specific) |
| flashcards `src/lib/csv.ts` | 114 | RFC 4180 parser with `parseCsvRecords` and errors that carry line numbers |
| components `display/Table.svelte` `exportCSV` | 15 | Writer that escapes values but not headers. It misses a lone `\r`, has no guard against spreadsheet formulas (`=`, `+`, `-`, `@`), and adds no BOM, so Excel shows UTF-8 text garbled. |

All of them are zero-dependency, which is right. They belong in one place.

## API

In `packages/utilities/src/helpers/`, exported from `@delightstack/utilities`.

### `zip.helper.ts`

```ts
interface ZipInput {
  name: string;                       // UTF-8, '/' for folders
  data: Uint8Array | Blob | ReadableStream<Uint8Array> | string;
  modified?: Date;                    // default: the archive's mtime
  compress?: boolean;                 // default: by extension (store .jpg/.png/.pdf/.zip/...)
}

/** Streams an archive, one entry in memory at a time. Zip64 is used when needed. */
function createZipStream(
  entries: Iterable<ZipInput> | AsyncIterable<ZipInput>,
  options?: { mtime?: Date },
): ReadableStream<Uint8Array>;

/** For small browser downloads */
function zipBlob(entries: ZipInput[], options?: { mtime?: Date }): Promise<Blob>;

interface ZipSource { size: number; read(offset: number, length: number): Promise<Uint8Array> }
function bytesSource(bytes: Uint8Array): ZipSource;
function readZip(source: ZipSource): Promise<ZipEntryInfo[]>;   // central directory only
// ZipEntryInfo: { name, size, compressed_size, modified, bytes(), stream() }

function zipSafeName(raw: string, fallback?: string): string;
function crc32(bytes: Uint8Array, previous?: number): number;
```

- **Writer layout:** foreverfamily's. Every entry uses a data descriptor (bit 3)
  and a Zip64 extra field. The central directory adds Zip64 records only when a
  value overflows 32 bits. So archives of any size stream without knowing sizes
  up front, and small ones open everywhere.
- **Deflate:** `CompressionStream('deflate-raw')` and its inflate counterpart.
  Both are Baseline and available in workerd. Already-compressed formats are
  stored, because compressing them again costs CPU in a Worker and saves nothing
  (aquillity's reasoning).
- **Reader:** delightwrite's design. It reads the end-of-central-directory
  record and the central directory through `ZipSource`, never the whole
  archive. It rejects paths with `..` or a leading `/` (zip-slip), and caps
  entry counts and inflated sizes against zip bombs.

### `csv.helper.ts`

```ts
function parseCsv(text: string, options?: { delimiter?: string }): string[][];
function parseCsvRecords(text: string, options?: { delimiter?: string }): Record<string, string>[];
function toCsv(
  rows: unknown[][],
  options?: { headers?: string[]; bom?: boolean; delimiter?: string; escape_formulas?: boolean },
): string;
```

- **Parser** (RFC 4180): CRLF, LF or CR row endings; quoted fields holding
  delimiters, quotes and newlines; doubled quotes; a leading BOM. A trailing
  newline is optional. Malformed input throws a `DelightError` (400) with the
  line and column. `parseCsvRecords` pads short rows and drops blank ones
  (flashcards).
- **Writer:** quotes any field holding the delimiter, a quote, `\r` or `\n`,
  headers included. `escape_formulas` (default `true`) prefixes `'` to a field
  starting with `=`, `+`, `-`, `@`, a tab or `\r`, the standard guard against
  CSV injection. `bom: true` makes Excel read UTF-8.
- aquillity's contact column mapping stays in aquillity.

## Then

- Table's `exportCSV` uses `toCsv`, which fixes the header escaping, formula
  and BOM issues above.
- Each app swaps its local copy for the helper and deletes it (separate repos,
  separate approval). The local test files move into utilities as the
  package's tests where they cover the same cases.

## Tests

- Round trip: write with each option, read back with `readZip`, compare bytes
  and CRCs.
- Interop: archives written by the helper pass `unzip -t` and Python's
  `zipfile` in a test script. Fixtures made by `zip` and by macOS Finder read
  correctly.
- Zip64: a synthetic entry over 4 GiB as a stream of zero chunks, checking the
  records without holding the data.
- CSV: the union of the aquillity and flashcards test cases, plus writer
  escaping and formula guards.

## Difficulty

3/10: four working implementations to draw from, and a well-specified format.
