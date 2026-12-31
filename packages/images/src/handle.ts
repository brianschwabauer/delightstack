import { publicError } from '@delightstack/utilities';
import type { CreateImageHandleOptions, RequestEventLike } from './types.js';

/**
 * Mid-gray at low opacity rather than a light fill: the placeholder sits on
 * whatever the page is, and a #f0f0f0 box is a glaring white slab on a dark
 * one. A translucent gray reads as a quiet empty frame on light and dark alike.
 */
const DEFAULT_PLACEHOLDER = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
  <rect width="400" height="300" fill="#808080" fill-opacity="0.14"/>
  <text x="200" y="158" text-anchor="middle" fill="#808080"
    font-family="system-ui,sans-serif" font-size="16">Image not found</text>
</svg>`;

/**
 * The only stored types this handle serves inline. Anything else in the
 * bucket (an original kept as HEIC/TIFF/RAW, or stored as
 * `application/octet-stream` by an older version) is sent as an
 * `application/octet-stream` attachment, so nothing but an image can ever
 * render on the app's origin.
 */
const SERVABLE_TYPES = new Set([
	'image/jpeg',
	'image/png',
	'image/webp',
	'image/avif',
	'image/gif',
	'image/svg+xml',
]);

/**
 * An SVG is a document that can carry script. The sanitizer removes what it
 * finds; this policy makes anything it misses inert when the file is opened
 * directly (inline styles stay so the image still renders).
 */
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";

/**
 * A disposition with a plain-ASCII `filename` for old clients and an
 * RFC 5987 `filename*` carrying the real name.
 */
function contentDisposition(type: 'inline' | 'attachment', file_name: string): string {
	const fallback = file_name.replace(/[^\x20-\x7e]|["\\]/g, '_');
	const encoded = encodeURIComponent(file_name).replace(
		/['()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * The one entity tag in an `If-Match` / `If-None-Match` value, unquoted (R2
 * compares against the bare etag). A list or `*` gives `undefined`: R2 takes
 * a single etag, and skipping the condition only costs a full response.
 */
function singleEtag(value: string | null): string | undefined {
	if (!value) return undefined;
	const match = /^\s*(?:W\/)?"([^"]*)"\s*$/.exec(value);
	return match ? match[1] : undefined;
}

/** An HTTP date header as a `Date`, or `undefined` when absent or invalid. */
function httpDate(value: string | null): Date | undefined {
	if (!value) return undefined;
	const time = Date.parse(value);
	return Number.isNaN(time) ? undefined : new Date(time);
}

/**
 * The request's conditional headers as an `R2Conditional`. When both are
 * sent, the etag header wins over its date counterpart (RFC 9110 §13.2.2).
 * `undefined` when there is nothing to evaluate.
 */
function conditionalFrom(headers: {
	get(name: string): string | null;
}): R2Conditional | undefined {
	const condition: R2Conditional = {};
	const if_match = headers.get('If-Match');
	const if_none_match = headers.get('If-None-Match');
	const etag_matches = singleEtag(if_match);
	const etag_does_not_match = singleEtag(if_none_match);
	if (etag_matches !== undefined) condition.etagMatches = etag_matches;
	if (etag_does_not_match !== undefined) condition.etagDoesNotMatch = etag_does_not_match;
	const uploaded_before = if_match
		? undefined
		: httpDate(headers.get('If-Unmodified-Since'));
	const uploaded_after = if_none_match
		? undefined
		: httpDate(headers.get('If-Modified-Since'));
	if (uploaded_before) condition.uploadedBefore = uploaded_before;
	if (uploaded_after) condition.uploadedAfter = uploaded_after;
	if (Object.keys(condition).length === 0) return undefined;
	// HTTP dates carry whole seconds; R2 stores milliseconds.
	if (uploaded_before || uploaded_after) condition.secondsGranularity = true;
	return condition;
}

/** How long a request waits for a picture that is still being processed */
const PROCESSING_WAIT_MS = 60_000;

/**
 * How old an upload may be for its picture to count as on its way. An upload
 * whose processing failed stays in the bucket for a retry; without a limit,
 * every request for that picture would wait.
 */
const PROCESSING_WINDOW_MS = 10 * 60_000;

/**
 * The picture at `key` once it is there, or null when it isn't coming: no
 * upload is waiting for it, the upload is old, or the wait ran out. An `<img>`
 * never asks again after a 404, so a page that shows a picture seconds after
 * its upload would keep the "not found" box until it is reloaded.
 */
async function whenProcessed(
	bucket: R2Bucket,
	key: string,
	raw_key: string,
): Promise<R2ObjectBody | null> {
	const give_up_at = Date.now() + PROCESSING_WAIT_MS;
	for (let delay = 250; ; delay = Math.min(delay * 2, 1000)) {
		// The upload is looked up before the picture. Processing writes the
		// picture first and deletes the upload last, so with no upload and then
		// no picture, there is nothing to wait for.
		const upload = await bucket.head(raw_key);
		const object = await bucket.get(key);
		if (object || !upload) return object;
		const now = Date.now();
		if (now >= give_up_at || now - upload.uploaded.getTime() > PROCESSING_WINDOW_MS) {
			return null;
		}
		await new Promise((resolve) => setTimeout(resolve, delay));
	}
}

/**
 * Create a SvelteKit Handle function for serving images from R2.
 *
 * Intercepts requests to the CDN prefix path, reads R2 objects,
 * and returns them with correct headers. Supports ETag/304 conditional
 * requests and serves a customizable SVG placeholder for missing images. A
 * request for a picture that is still being processed waits for it.
 *
 * Usage:
 *   import { sequence } from '@sveltejs/kit/hooks';
 *   const imageHandle = createImageHandle({
 *     bucket: (event) => event.platform!.env.MEDIA_BUCKET,
 *   });
 *   export const handle = sequence(imageHandle, ...otherHandles);
 */
export function createImageHandle(options: CreateImageHandleOptions) {
	const prefix = (options.prefix ?? 'images').replace(/\/$/, '');
	const cdnPrefix = (options.cdn_prefix ?? '/cdn/image').replace(/\/$/, '') + '/';
	const defaultVariant = options.default_variant ?? 'default';
	const placeholder = options.placeholder ?? DEFAULT_PLACEHOLDER;

	function notFound(): Response {
		return new Response(placeholder, {
			status: 404,
			headers: {
				'Content-Type': 'image/svg+xml',
				'Cache-Control': 'no-cache',
				'X-Content-Type-Options': 'nosniff',
				'Content-Security-Policy': SVG_CSP,
			},
		});
	}

	// Generic over the event so the returned function is assignable to
	// SvelteKit's `Handle` type (a concrete `resolve: (event: RequestEventLike)
	// => …` parameter would reject Kit's `resolve` under contravariance).
	return async function handle<Event extends RequestEventLike>({
		event,
		resolve,
	}: {
		event: Event;
		resolve: (event: Event) => Promise<Response> | Response;
	}): Promise<Response> {
		// Only intercept requests under the CDN prefix
		if (!event.url.pathname.startsWith(cdnPrefix)) {
			return resolve(event);
		}

		const path = event.url.pathname.slice(cdnPrefix.length);
		const segments = path.split('/').filter(Boolean);
		const id = segments[0];
		const variant = segments[1] || defaultVariant;

		// Validate id and variant — reject empty, slashes, backslashes, or path traversal
		if (
			!id ||
			id.includes('..') ||
			id.includes('/') ||
			id.includes('\\') ||
			variant.includes('..') ||
			variant.includes('/') ||
			variant.includes('\\')
		) {
			return notFound();
		}

		const key = `${prefix}/${id}/${variant}`;
		try {
			const bucket = options.bucket(event);

			// One conditional read: R2 evaluates If-None-Match / If-Modified-Since
			// (and If-Match / If-Unmodified-Since) and returns the object without
			// a body when the precondition fails. The condition is a plain object,
			// not the request's Headers: a Headers instance cannot cross the
			// platform proxy that serves R2 in `vite dev` and prerendering.
			const only_if = conditionalFrom(event.request.headers);
			let object = await (only_if
				? bucket.get(key, { onlyIf: only_if })
				: bucket.get(key));

			object ??= await whenProcessed(bucket, key, `${prefix}-raw/${id}`);
			if (!object) {
				return notFound();
			}

			const content_type = (object.httpMetadata?.contentType ?? '')
				.split(';')[0]
				.trim()
				.toLowerCase();
			const download = !SERVABLE_TYPES.has(content_type);

			// A browser may still hold this object cached inline under its stored
			// type from an older version, so a download is never answered with a
			// 304 that would let that copy stand.
			if (download && !('body' in object && object.body)) {
				object = await bucket.get(key);
				if (!object) return notFound();
			}

			// Build response headers
			const headers = new Headers();
			headers.set('Content-Type', download ? 'application/octet-stream' : content_type);
			headers.set(
				'Cache-Control',
				object.httpMetadata?.cacheControl ?? 'public, max-age=31536000, immutable',
			);
			headers.set('ETag', object.httpEtag);
			headers.set('X-Content-Type-Options', 'nosniff');
			if (content_type === 'image/svg+xml') {
				headers.set('Content-Security-Policy', SVG_CSP);
			}

			if (!('body' in object) || !object.body) {
				const request_headers = event.request.headers;
				const failed_match =
					request_headers.get('If-Match') || request_headers.get('If-Unmodified-Since');
				return new Response(null, { status: failed_match ? 412 : 304, headers });
			}

			if (object.size !== undefined) {
				headers.set('Content-Length', String(object.size));
			}

			// Expose image dimensions
			if (object.customMetadata?.width) {
				headers.set('X-Image-Width', object.customMetadata.width);
			}
			if (object.customMetadata?.height) {
				headers.set('X-Image-Height', object.customMetadata.height);
			}

			// Content-Disposition: other types always download; an original image
			// carries its filename inline
			const file_name = object.customMetadata?.['original-filename'];
			if (download) {
				headers.set(
					'Content-Disposition',
					file_name ? contentDisposition('attachment', file_name) : 'attachment',
				);
			} else if (variant === 'original' && file_name) {
				headers.set('Content-Disposition', contentDisposition('inline', file_name));
			}

			return new Response(object.body, {
				status: 200,
				headers,
			});
		} catch (error: unknown) {
			// A SvelteKit `redirect()` thrown by `bucket()` is for SvelteKit
			if (error && typeof error === 'object' && 'location' in error) throw error;
			const response = publicError(error, '@delightstack/images').toResponse();
			response.headers.set('Cache-Control', 'no-store');
			return response;
		}
	};
}
