# @delightstack/images

Cloudflare Container-based image processing for Cloudflare Workers. Upload an image, get back optimized variants, rich metadata, ThumbHash placeholders, extracted colors, and everything else needed to display images beautifully on the web.

## Features

- **Optimized variants** -- Resize and encode to AVIF, WebP, JPEG, or PNG with configurable quality and fit strategies
- **Rich metadata** -- Dimensions, EXIF (orientation, GPS, date taken), color space, ICC profile, bit depth, frame count
- **Color extraction** -- Background color (1x1 resize) and accent color (node-vibrant), both in OKLCH for native CSS use
- **ThumbHash placeholders** -- ~33 char base64 hash decoded to a blurred ~32x32 preview; supports transparency and aspect ratio
- **Face-aware avatar cropping** -- MediaPipe BlazeFace detection for intelligent square crops
- **Watermarks** -- Text or image overlays with repeat/center/corner layouts, opacity, rotation, and gap control
- **Special format handling** -- SVG sanitization and rendering, animated GIF/WebP preservation, first-frame stills
- **CDN serving** -- SvelteKit hook with ETag/304, immutable caching, an image-only content-type allow-list, and SVG 404 placeholder
- **Display props** -- `toImageProps()` feeds `<Image>` from `@delightstack/components` its background color, ThumbHash blur-up and `srcset`
- **Two integration modes** -- Async database-backed processing (Mode 1) or synchronous standalone calls (Mode 2)

## Architecture

The package has two halves: **worker-side code** (runs in your Cloudflare Worker) and a **Docker container** (runs in Cloudflare Containers with full native library access).

```
┌───────────────────────────────────────────────────────────────────────┐
│  Your Worker / Database DO                                            │
│                                                                       │
│  ┌──────────────────┐    ┌──────────┐    ┌──────────────────────────┐ │
│  │ imageProcessing()│───▶│ R2 Bucket│    │ Container Durable Object │ │
│  │ or processImage()│    │ (storage)│    │ (ImageProcessorContainer)│ │
│  └────────┬─────────┘    └──────────┘    └───────────┬──────────────┘ │
│           │                                          │                │
│           │              DO alarm / RPC call         │                │
│           └──────────────────────────────────────────┘                │
└───────────────────────────────────────────────────────────────────────┘
                                                       │
                                          Cloudflare Container bridge
                                                       │
                                                       ▼
┌─────────────────────────────────────────────────────────────────────┐
│  Docker Container (Bun + Sharp/libvips)                             │
│                                                                     │
│  HTTP POST /process                                                 │
│  ┌────────────┐  ┌───────────┐  ┌───────────┐  ┌──────────────────┐ │
│  │ Validation │─▶│ Metadata  │─▶│ ThumbHash │─▶│ Variant encoding │ │
│  │ (size,dims)│  │ (EXIF,GPS)│  │ (32x32)   │  │ (resize, format) │ │
│  └────────────┘  └───────────┘  └───────────┘  └──────────────────┘ │
│                                                        │            │
│  Responds with multipart/mixed:                        ▼            │
│  Part 1: JSON (metadata + thumbhash + variant info)                 │
│  Part 2+: Binary variant data (one part per variant)                │
└─────────────────────────────────────────────────────────────────────┘
```

### Why this architecture?

**Why a separate Docker container?** Cloudflare Workers can't run native code like Sharp/libvips. Cloudflare Containers run full Docker images with native library access, giving us the Sharp ecosystem (AVIF, SVG rendering, face detection via MediaPipe). The container scales to zero when idle (~2-3s cold start) and has no internet access for security.

**Why a Container DO wrapping the container?** The Container DO manages the lifecycle -- it boots the container on first request and provides a stable RPC interface. It also pre-fetches watermark images from R2 before sending them to the container (which has no network access).

**Why alarms for async processing?** Durable Object alarms are durable timers that survive Worker restarts. When you upload an image, the DO schedules an alarm, stores processing options in SQLite, and returns immediately. The alarm fires, processes the image, and updates the database record. If processing fails for a reason other than the file itself, the picture is tried again 10 s later, then after 20 s, 40 s and 80 s, five attempts in all, so a container that is restarting or being rolled out has time to come back. This is simpler and more reliable than queues or external job systems -- no extra infrastructure, no delivery guarantees to worry about, and the retry logic lives right next to the data.

**Why multipart/mixed responses?** The container needs to return JSON metadata alongside multiple binary image variants in a single HTTP response. Multipart/mixed avoids base64-encoding overhead and lets us stream binary data directly. The worker-side code parses the boundary-delimited parts and uploads each variant to R2.

**Why extensionless R2 keys?** Image variants are stored at keys like `images/{id}/default` with no file extension. The format is stored in R2's Content-Type metadata. This means you can change output formats (e.g., switch from WebP to AVIF) without changing any URLs -- existing keys still work, and `Cache-Control: immutable` means browsers keep using cached versions until the ID changes.

## Quickstart (Mode 1: Database Integration)

Async, non-blocking processing with automatic database tracking. Best for apps where users upload images and you want processing to happen in the background.

**1. Install:**

```bash
pnpm add @delightstack/images
```

**2. Add to `wrangler.toml`:**

```toml
[[containers]]
class_name = "ImageProcessorContainer"
image = "node_modules/@delightstack/images/container"
max_instances = 5
instance_type = "standard-1"

[[durable_objects.bindings]]
name = "IMAGE_PROCESSOR"
class_name = "ImageProcessorContainer"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["ImageProcessorContainer"]

[[r2_buckets]]
binding = "MEDIA_BUCKET"
bucket_name = "my-media"
```

A 12-megapixel phone photo needs about 500 MB of memory, and one from a 48-megapixel phone 1.1 GB. `lite` (256 MiB) can't process either. Cloudflare bills CPU by use, so a faster size costs little more per picture: `standard-1` takes about 9 seconds for a 12-megapixel photo and `standard-2` about 5.

**3. Wire into your database Durable Object:**

```typescript
// Worker entry point
import { DatabaseServer } from '@delightstack/database/worker';
import { imageProcessing, defineImageTable } from '@delightstack/images';
import { ImageProcessorContainer } from '@delightstack/images/worker';

// Re-export the Container Durable Object so wrangler finds it
export { ImageProcessorContainer };

const tables = { image: defineImageTable() /* , ...your other tables */ };

export class AppDatabase extends DatabaseServer<typeof tables> {
	readonly images;

	constructor(ctx: DurableObjectState, env: Env) {
		super(tables, () => undefined /* or your WebSocket DO */, ctx, env);
		this.images = imageProcessing(this, {
			container: () => env.IMAGE_PROCESSOR,
			bucket: () => env.MEDIA_BUCKET,
		});
	}
}
```

`ImageProcessorContainer` comes from `@delightstack/images/worker`, because it needs `cloudflare:workers`; the main entry only exports its type, so SvelteKit code can import `@delightstack/images` safely. Don't override `alarm()`: `imageProcessing()` registers its own handler with `DatabaseServer`, whose `alarm()` runs every registered handler. A subclass that does override `alarm()` must call `super.alarm()`, or uploads (and the database's own alarm work) stop running.

**4. Upload in your worker (or sveltekit app):**

```typescript
const image = await db.images.upload(file, {
	alt_text: 'Beach sunset',
	data: { user_id: currentUser.id },
});
// Returns immediately with processing_status: 'pending'
// Processing happens asynchronously via Durable Object alarm
```

Options that decide what happens to the original (set them on `imageProcessing()` as defaults, or per `upload()`; `avatar` is per upload only):

| Option                    | Default | Effect                                                                                                                                                               |
| ------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keep_original`           | `true`  | Store an `original` variant. `false` keeps only the resized variants                                                                                                 |
| `compress_original`       | `true`  | Re-encode the original at full resolution (AVIF, or WebP when animated). `false` stores the uploaded file byte for byte                                              |
| `strip_original_metadata` | `true`  | Drop EXIF (including GPS) and XMP from the re-encoded original, keeping its ICC profile and applying its orientation. `false` keeps all metadata                     |
| `avatar`                  | `false` | Face-aware square crop with a single 640px `thumbnail` and no original. Options you pass explicitly still apply; the `imageProcessing()` defaults do not override it |

The `original` variant is public to anyone with the image ID. Metadata extracted into the record (`date_taken`, `gps`) is captured before stripping and is unaffected by `strip_original_metadata`. With `compress_original: false` the original is the uploaded file itself, metadata included. An SVG's `original` is always its sanitized SVG, whatever these options say.

**Processing several pictures at once.** `concurrency` on `imageProcessing()` (default `3`) is how many pictures an alarm works on at the same time. Each runs on a container instance of its own, so keep it at or below `max_instances` in the wrangler config. The instance names are fixed (`image-processor`, `image-processor-2`, ...), so all databases of an app share the same few instances instead of starting some each. If an extra instance can't start, its picture goes back and is processed on one that did, without using up a try. Files are taken in turns when they are too large to hold in memory together.

```typescript
imageProcessing(this, {
	container: () => env.IMAGE_PROCESSOR,
	bucket: () => env.MEDIA_BUCKET,
	concurrency: 5, // with max_instances = 5
});
```

**5. Serve via CDN hook:**

```typescript
// src/hooks.server.ts
import { sequence } from '@sveltejs/kit/hooks';
import { createImageHandle } from '@delightstack/images';

const imageHandle = createImageHandle({
	bucket: (event) => event.platform!.env.MEDIA_BUCKET,
});

export const handle = sequence(imageHandle, ...otherHandles);
```

On SvelteKit 3 there is no `event.platform`: read the bindings from `env`, imported from `cloudflare:workers`.

**6. Display with `<Image>` from `@delightstack/components`:**

```svelte
<script>
	import { Image } from '@delightstack/components/media';
	import { toImageProps } from '@delightstack/images';
</script>

<Image {...toImageProps(photo)} />
```

### Mode 1 processing flow

```
upload(file, opts)
  │
  ├── 1. Reject uploads over 100 MB (FILE_TOO_LARGE)
  ├── 2. Create database record (status: 'pending')
  ├── 3. Store the raw upload at {prefix}-raw/{id} (application/octet-stream, never served as an image)
  ├── 4. Schedule DO alarm (fires in ~100ms)
  └── 5. Return record immediately
         │
         ▼
processAlarm()
  │
  ├── 1. Query pending images from SQLite, then for up to `concurrency` at once:
  ├── 2. Update status to 'processing'
  ├── 3. Check the raw upload's size (over 100 MB fails without reading it)
  ├── 4. Send the raw bytes to the image processing container via RPC
  ├── 5. Container returns: metadata + thumbhash + variant binaries
  ├── 6. Upload each variant to R2 (parallel)
  ├── 7. Delete the raw upload
  ├── 8. Update database record with all metadata, status 'processed'
  └── 9. Arm the alarm again: now if more pending images are due, or for when
         the soonest failed one may be tried again
```

An image that can't be processed because of the file itself (`FILE_TOO_LARGE`, `DIMENSIONS_TOO_LARGE`, `UNSUPPORTED_FORMAT`, `TOO_MANY_FRAMES`, `CORRUPTED_FILE`, `SVG_MALICIOUS`) is marked `failed` on the first attempt and its raw upload is deleted. Any other failure (container unavailable, timeout) goes back to `pending` and waits before its next try: 10 s after the first failure, then 20 s, 40 s and 80 s. The alarm is armed for the end of the wait, never later than an alarm something else already set. After the fifth failure the record is `failed` and the raw upload is kept: `retry(id)` starts a fresh set of attempts at once, and throws `FILE_NOT_FOUND` once the upload is gone.

Uploads stored by earlier versions at `{prefix}/{id}/original` that are still pending are read from there.

## Quickstart (Mode 2: Standalone)

Synchronous processing for one-off jobs where you don't need database tracking:

```typescript
import { processImage } from '@delightstack/images';
import { ImageProcessorContainer } from '@delightstack/images/worker';

export { ImageProcessorContainer };

const result = await processImage(env.IMAGE_PROCESSOR, {
	bucket: env.MEDIA_BUCKET,
	key: 'uploads/photo.jpg',
});
// result.metadata   → dimensions, EXIF, colors, etc.
// result.thumbhash  → "3OcRJYB4d3h/iIeHeEh3eIhw+j2w"
// result.variants   → [{ name: 'default', key: 'uploads/photo/default', ... }]
```

Variants go in a folder named after the input key without its extension: `uploads/photo.jpg` writes `uploads/photo/default`, `uploads/photo/thumbnail` and `uploads/photo/original`, so files in the same folder never overwrite each other's variants. `keep_original: false` deletes the input key once the variants are written.

## CDN Hook

The `createImageHandle()` function returns a SvelteKit `Handle` that serves images directly from R2. No database lookup needed -- everything required to serve the image (Content-Type, Cache-Control, dimensions) is stored as R2 object metadata.

```
GET /cdn/image/{id}/{variant}
  │
  ├── Conditional GET from R2 at {prefix}/{id}/{variant} (onlyIf: request headers)
  │   ├── Not found, upload still being processed → waits for the picture (up to 60 s)
  │   ├── Not found → 404 SVG placeholder (Cache-Control: no-cache)
  │   ├── Stored type not a web image → 200 download (application/octet-stream, attachment)
  │   ├── If-None-Match / If-Modified-Since matched → 304 Not Modified (web images only)
  │   └── Found → 200 with immutable cache headers
  │
  └── Headers set:
      ├── Cache-Control: public, max-age=31536000, immutable
      ├── ETag: (from R2 object)
      ├── X-Content-Type-Options: nosniff
      ├── Content-Security-Policy (SVG only): default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox
      ├── X-Image-Width / X-Image-Height (from R2 custom metadata)
      └── Content-Disposition (inline for an 'original' image, attachment for a download;
          ASCII filename plus UTF-8 filename*)
```

Only objects stored as `image/jpeg`, `image/png`, `image/webp`, `image/avif`, `image/gif` or `image/svg+xml` are served inline. Anything else under the prefix, such as an original kept as HEIC, TIFF or RAW, or one an older version stored as `application/octet-stream`, is sent as a download: `Content-Type: application/octet-stream`, `Content-Disposition: attachment` with the stored filename, and `X-Content-Type-Options: nosniff`. Raw uploads at `{prefix}-raw/{id}` are outside the served tree, so they are never served as an image or inline. With a nested upload prefix the raw key can fall under a shorter handle prefix (`images/avatars-raw/{id}` under a handle serving `images`), where it is reachable only as such a download.

A page can show a picture as soon as it is uploaded. While the raw upload is still waiting at `{prefix}-raw/{id}`, a request for one of its variants waits until the variant is written, for up to 60 seconds, instead of answering 404 (an `<img>` never asks again after a 404). It only waits for uploads from the last 10 minutes, so a picture whose processing failed gets its 404 at once after that.

The 404 placeholder uses `Cache-Control: no-cache`, so a reload asks again. Once the image exists, it gets `immutable` caching -- the ID is unique, so the content never changes.

When R2 or your `bucket()` function throws, the answer is JSON with `Cache-Control: no-store`. A 4xx keeps its message; from 500 up the browser gets a fixed sentence and the error itself goes to the server log.

## Displaying images

This package has no component of its own. `toImageProps(record)` turns an image record into props for `<Image>` from `@delightstack/components`: its background color, ThumbHash, alt text, dimensions, and a `srcset` of every variant except `original` and watermarked ones. `<Image>` shows the background color first, then the ThumbHash blur, then fades in the picture.

```svelte
<script>
	import { Image } from '@delightstack/components/media';
	import { imageURL, toImageProps } from '@delightstack/images';
</script>

<!-- Grid: responsive sizes pick the best variant -->
{#each photos as photo}
	<Image {...toImageProps(photo)} sizes="(max-width: 768px) 50vw, 33vw" />
{/each}

<!-- Building URLs yourself -->
<svelte:head>
	<meta property="og:image" content={imageURL(image.id, 'default')} />
</svelte:head>
<a href={imageURL(image.id, 'original')} download>Download original</a>
```

Pass `{ cdn_prefix }` as the second argument when the CDN hook serves another path than `/cdn/image`. `decodeThumbHash(hash)` turns a ThumbHash into a `data:image/png` URL, on the server too.

## Processing Pipeline

The container runs different pipelines depending on the input format:

```
Input file
  │
  ├── Validate (size limits, dimension limits, supported format)
  │
  ├── Detect MIME type (magic bytes, not file extension)
  │
  ├─── SVG?
  │    ├── Sanitize (remove scripts, event handlers, external refs, DOCTYPE;
  │    │   repeat until stable, then refuse anything dangerous left or any DTD entity)
  │    ├── Extract dimensions from viewBox/width/height
  │    ├── Draw it once, large enough for the largest variant
  │    ├── Resize, watermark and encode every variant from that drawing
  │    └── Store the sanitized SVG as 'original'
  │
  └─── Image (JPEG, PNG, WebP, AVIF, GIF, TIFF)
       │
       ├── Extract metadata (Sharp: dimensions, orientation, EXIF, GPS, ICC)
       ├── Turn a still upright once (EXIF orientation), so every step below sees it as shown
       ├── Extract colors (1x1 resize → background OKLCH, node-vibrant → accent OKLCH)
       ├── Generate ThumbHash (resize to ≤100px, 4-channel RGBA)
       │
       ├── Avatar mode?
       │   ├── Yes: Face detection (MediaPipe) → square crop around largest face
       │   └── No face found: Attention-based crop (Sharp strategy)
       │
       ├── For each variant config:
       │   ├── Resize (inside or cover fit)
       │   ├── Animated? WebP keeps every frame, other formats get the first frame
       │   ├── Has transparency? Kept, except in a JPEG, which gets a `background`
       │   ├── Apply watermark if configured
       │   └── Encode to target format
       │
       └── Compressed original? Re-encode at full resolution as AVIF
           (EXIF/GPS/XMP dropped, ICC kept, unless strip_original_metadata: false)
```

### Default variants

When no custom variants are specified:

| Variant     | Max dimension | Format | Quality | Fit    |
| ----------- | ------------- | ------ | ------- | ------ |
| `default`   | 2048px        | AVIF   | 50      | inside |
| `thumbnail` | 640px         | AVIF   | 50      | cover  |

Plus an `original` variant when `keep_original` is on: a full-resolution AVIF re-encode by default, or the uploaded file as-is with `compress_original: false`. Watermarks apply to the configured variants, not to `original`.

### What each format can hold

| Variant `format` | Animated input                    | See-through input                       |
| ---------------- | --------------------------------- | --------------------------------------- |
| `webp`           | Stays animated                    | Stays see-through                       |
| `avif`, `png`    | Still picture of the first frame  | Stays see-through                       |
| `jpeg`           | Still picture of the first frame  | Filled with `background` (white if unset) |

- **Animations.** For an animation _and_ a small AVIF for photos, ask for WebP: a variant with `format: 'avif'` is a still. When you name no variants at all, the two default ones become animated WebP for an animated upload.
- **JPEG has no transparency.** Set `background` on the variant to any CSS color to choose what shows through instead of white. The other formats ignore it.
- **SVG.** A drawing has no size of its own to stay under, so its variants are always as large as `max_dimension` asks, even for a 24px icon. With `fit: 'cover'` the long edge stops at 4096px. Text is drawn in Liberation Sans, Serif or Mono, since the container has no other fonts.

```typescript
variants: [
	{ name: 'default', max_dimension: 2048, format: 'webp' },
	{ name: 'share', max_dimension: 1200, format: 'jpeg', background: 'oklch(0.97 0.01 90)' },
];
```

**Fit strategies:**

- `inside` -- The long edge fits within `max_dimension`. An 8000x6000 photo at max 2048 becomes 2048x1536. Good for detail views.
- `cover` -- The short edge fits within `max_dimension`. The same photo at max 640 becomes 854x640. Good for thumbnails where you want to fill a fixed-size container.

## Supported Formats

**Input formats:**

| Category | Formats                                 |
| -------- | --------------------------------------- |
| Common   | JPEG, PNG, WebP, AVIF, GIF              |
| Other    | TIFF                                    |
| Vector   | SVG (sanitized; variants are drawn from it) |
| Animated | GIF, animated WebP                      |

**Not supported yet:** HEIC photos from iPhones, PDF, camera RAW, BMP, ICO, JPEG 2000 and JPEG XL. The pipeline recognizes them, but the Sharp build in the container has no decoder for them, so they fail at once with `UNSUPPORTED_FORMAT`. (HEIC needs an HEVC decoder, which Sharp's prebuilt libvips leaves out.) Convert them before uploading.

**Output formats:** AVIF (default), WebP, JPEG, PNG. A sanitized SVG is also stored as `original`.

## Input Limits

| Constraint             | Limit              |
| ---------------------- | ------------------ |
| File size (images)     | 50 MB              |
| File size (camera RAW) | 100 MB             |
| File size (SVG)        | 5 MB               |
| Pixel dimensions       | 256 megapixels max |
| Single side            | 32,768px max       |

## Error Codes

| Code                    | Status | When                                                       |
| ----------------------- | ------ | ---------------------------------------------------------- |
| `FILE_NOT_FOUND`        | 404    | R2 key doesn't exist                                       |
| `FILE_TOO_LARGE`        | 400    | Exceeds size limit for its format (or 100 MB on upload)    |
| `DIMENSIONS_TOO_LARGE`  | 400    | Exceeds pixel or single-side limit                         |
| `UNSUPPORTED_FORMAT`    | 400    | Unrecognized, or the container has no decoder for it       |
| `TOO_MANY_FRAMES`       | 400    | Animated image exceeds frame limit                         |
| `CORRUPTED_FILE`        | 400    | Can't decode the image data                                |
| `SVG_MALICIOUS`         | 400    | SVG declares DTD entities, has javascript: URLs, or still holds scripts, handlers or external references after sanitizing |
| `PROCESSING_TIMEOUT`    | 504    | Processing exceeded 60 seconds                             |
| `CONTAINER_UNAVAILABLE` | 503    | Container failed to start                                  |
| `INTERNAL_ERROR`        | 500    | Unexpected error                                           |

## Design Decisions

### Why AVIF as default output (not WebP or JPEG)

AVIF at quality 50 matches JPEG at quality 80-85 perceptually, at roughly half the file size. It's ~20-30% smaller than WebP at equivalent visual quality. All modern browsers support AVIF (Chrome, Firefox, Safari 16+, Edge). For animated content the default variants fall back to WebP, since AVIF animation support is still immature.

### Why ThumbHash (not BlurHash)

ThumbHash is strictly superior for our use case: it encodes more detail, supports transparency, includes aspect ratio, requires no configuration (no component count tuning), and is similarly tiny (~33 chars base64 vs ~25 for BlurHash).

### Why OKLCH for colors (not hex/RGB/HSL)

OKLCH is perceptually uniform -- adjusting the `l` (lightness) component gives predictable visual results. It has native CSS support via `oklch()`. The `l` and `c` components make it trivial to create light/dark/muted theme variations programmatically. It's part of CSS Colors Level 4 and is the future default for color manipulation.

### Why Bun + Sharp in the container

Same language as the rest of the stack (TypeScript). Bun provides fast startup and native TS execution (no build step). Sharp wraps libvips, the fastest open-source image processing library, with the largest npm ecosystem of complementary packages (file-type, culori, thumbhash, node-vibrant, MediaPipe). The container runs in Docker, so we have full native library access without Workers restrictions.

### Why separate DOs (not merging container into the database DO)

The database DO handles your app's business logic. The container DO manages a Docker container lifecycle. Merging them would mean every database DO instance boots a container, even if it never processes images. Keeping them separate means the container scales independently (most apps need far fewer container instances than database instances), and you can share one container across multiple databases.

## Exports

| Export                    | Import                           | Description                                                                                         |
| ------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------- |
| `ImageProcessorContainer` | `@delightstack/images/worker`    | Container DO class -- re-export from your worker (the main entry exports only its type)             |
| `processImage()`          | `@delightstack/images`           | Standalone synchronous processing (Mode 2)                                                          |
| `imageProcessing()`       | `@delightstack/images`           | Database integration factory (Mode 1) with `upload`, `delete`, `retry`, `getStatus`, `processAlarm` |
| `defineImageTable()`      | `@delightstack/images`           | Database schema helper for `@delightstack/database`                                                 |
| `createImageHandle()`     | `@delightstack/images`           | SvelteKit server hook for serving images from R2                                                    |
| `decodeThumbHash()`       | `@delightstack/images`           | Decode base64 thumbhash to `data:image/png` URL (works server-side)                                 |
| `imageURL()`              | `@delightstack/images`           | Build CDN URLs: `imageURL(id, variant?, prefix?)`                                                   |
| `toImageProps()`          | `@delightstack/images`           | Props for `<Image>` from `@delightstack/components`: `toImageProps(record, { cdn_prefix? })`        |
| `createError()`           | `@delightstack/images`           | A `DelightError` for an image error code, with its status and message                               |

All types are also exported from the main entry point (`ErrorCode`, `WatermarkConfig`, `VariantConfig`, `ProcessImageOptions`, `UploadOptions`, `ImageMetadata`, `OutputVariant`, `ProcessImageResult`, `ImageRecord`, `CreateImageHandleOptions`, `ImageProcessingOptions`, etc.).

## Project Structure

```
packages/images/
├── package.json
├── tsconfig.json
│
├── src/                        # Worker-side code (imported by consuming apps)
│   ├── index.ts                # Public API re-exports
│   ├── types.ts                # All TypeScript types and interfaces
│   ├── errors.ts               # createError(): a DelightError for each image error code
│   ├── container.ts            # ImageProcessorContainer DO class + multipart parser
│   ├── process.ts              # processImage() -- standalone Mode 2 helper
│   ├── integration.ts          # imageProcessing() -- Mode 1 database integration factory
│   ├── schema.ts               # defineImageTable() for @delightstack/database
│   ├── handle.ts               # createImageHandle() -- SvelteKit CDN hook
│   ├── image-helpers.ts        # decodeThumbHash(), imageURL(), toImageProps()
│   └── worker.ts               # ImageProcessorContainer (Workers runtime only)
│
├── container/                  # Docker container (Cloudflare Containers)
│   ├── Dockerfile              # Multi-stage build: Bun + Alpine + libvips + Poppler
│   ├── package.json            # Container-only deps: sharp, file-type, culori, etc.
│   └── src/
│       ├── server.ts           # Bun.serve HTTP server on port 8080
│       ├── pipeline.ts         # Pipeline orchestration (routes to SVG/image flows)
│       ├── validation.ts       # Input validation (size, dimensions, format)
│       ├── mime.ts             # MIME detection from magic bytes
│       ├── metadata.ts         # EXIF, GPS, dimensions, orientation, animation
│       ├── colors.ts           # Background + accent color extraction (OKLCH)
│       ├── thumbhash.ts        # ThumbHash generation
│       ├── variants.ts         # Variant resize + encode (AVIF/WebP/JPEG/PNG)
│       ├── face-crop.ts        # Face detection + square crop (MediaPipe)
│       ├── watermark.ts        # Text/image watermark compositing
│       ├── svg.ts              # SVG sanitization + dimension extraction
│       ├── pdf.ts              # PDF first-page rendering (unsupported: the bundled Sharp has no PDF decoder)
│       └── vendor.d.ts         # Type declarations for third-party modules
│
└── tests/
    ├── e2e-mode1.test.ts       # End-to-end: database integration flow
    ├── e2e-mode2.test.ts       # End-to-end: standalone processing flow
    ├── exif.test.ts            # Metadata capture and stripping (needs container/node_modules)
    ├── formats.test.ts         # What each input gives in each format (needs container/node_modules)
    ├── handle.test.ts          # CDN hook tests
    └── image-helpers.test.ts   # Helper utility tests
```

## Cost and Performance

### Processing time estimates

| Input                     | Size   | Time  |
| ------------------------- | ------ | ----- |
| JPEG photo (12MP)         | 5 MB   | 1-3s  |
| PNG with transparency     | 10 MB  | 2-4s  |
| Animated GIF (100 frames) | 20 MB  | 5-15s |
| SVG                       | 100 KB | <1s   |

Add ~2-3s for cold start if the container was sleeping.

### Cost estimates (Cloudflare Containers, `standard-1`)

| Scenario                                             | Monthly cost |
| ---------------------------------------------------- | ------------ |
| 100 images/day, container sleeps most of the time    | ~$2-5        |
| 1,000 images/day, container active ~4 hours          | ~$10-20      |
| 10,000 images/day, container active most of the time | ~$40-80      |

Costs are dominated by R2 storage ($0.015/GB/month) and R2 operations ($4.50/million writes) for most workloads, not the container compute.
