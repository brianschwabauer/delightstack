import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DelightError } from '@delightstack/utilities';
import { createImageHandle } from '../src/handle';

function createMockR2Object(overrides: any = {}) {
	return {
		body: new ReadableStream(),
		httpEtag: '"abc123"',
		httpMetadata: {
			contentType: 'image/avif',
			cacheControl: 'public, max-age=31536000, immutable',
		},
		customMetadata: {
			width: '1920',
			height: '1080',
		},
		...overrides,
	};
}

/** R2 `get` with `onlyIf`: a matching If-None-Match returns the object without a body */
function createMockBucket(objects: Record<string, any> = {}) {
	return {
		get: vi.fn(
			async (key: string, options?: { onlyIf?: { etagDoesNotMatch?: string } }) => {
				const object = objects[key];
				if (!object) return null;
				const etag_does_not_match = options?.onlyIf?.etagDoesNotMatch;
				if (
					etag_does_not_match !== undefined &&
					`"${etag_does_not_match}"` === object.httpEtag
				) {
					const { body: _body, ...without_body } = object;
					return without_body;
				}
				return object;
			},
		),
		head: vi.fn(async (key: string) =>
			objects[key]
				? { httpEtag: objects[key].httpEtag, uploaded: objects[key].uploaded }
				: null,
		),
	};
}

function createMockEvent(pathname: string, headers: Record<string, string> = {}) {
	return {
		url: new URL(`http://localhost${pathname}`),
		request: {
			headers: new Map(Object.entries(headers)),
			get: (name: string) => headers[name],
		},
	};
}

// Patch the mock event to use proper Headers-like get
function patchRequestHeaders(event: any, headers: Record<string, string>) {
	event.request.headers = {
		get(name: string) {
			return headers[name.toLowerCase()] ?? headers[name] ?? null;
		},
	};
	return event;
}

describe('createImageHandle', () => {
	let bucket: any;
	let resolve: any;

	beforeEach(() => {
		bucket = createMockBucket();
		resolve = vi.fn(async () => new Response('passthrough', { status: 200 }));
	});

	function createHandle(overrides: any = {}) {
		return createImageHandle({
			bucket: () => bucket,
			...overrides,
		});
	}

	describe('request routing', () => {
		it('passes through non-CDN requests', async () => {
			const handle = createHandle();
			const event = createMockEvent('/api/users');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(resolve).toHaveBeenCalledWith(event);
			expect(await res.text()).toBe('passthrough');
		});

		it('intercepts CDN prefix requests', async () => {
			const r2Obj = createMockR2Object();
			bucket = createMockBucket({ 'images/abc/default': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(resolve).not.toHaveBeenCalled();
			expect(res.status).toBe(200);
		});

		it('uses custom CDN prefix', async () => {
			const handle = createHandle({ cdn_prefix: '/media' });
			const event = createMockEvent('/media/abc/default');
			patchRequestHeaders(event, {});

			await handle({ event, resolve });

			expect(resolve).not.toHaveBeenCalled();
		});

		it('passes through when path does not start with CDN prefix', async () => {
			const handle = createHandle({ cdn_prefix: '/media' });
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {});

			await handle({ event, resolve });

			expect(resolve).toHaveBeenCalled();
		});
	});

	describe('serving images', () => {
		it('serves image with correct Content-Type', async () => {
			const r2Obj = createMockR2Object({
				httpMetadata: { contentType: 'image/webp', cacheControl: 'public, max-age=3600' },
			});
			bucket = createMockBucket({ 'images/abc/default': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.headers.get('Content-Type')).toBe('image/webp');
			expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600');
		});

		it('uses default immutable Cache-Control when R2 has none', async () => {
			const r2Obj = createMockR2Object({
				httpMetadata: { contentType: 'image/avif' },
			});
			bucket = createMockBucket({ 'images/abc/default': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.headers.get('Cache-Control')).toBe(
				'public, max-age=31536000, immutable',
			);
		});

		it('sets ETag header', async () => {
			const r2Obj = createMockR2Object({ httpEtag: '"xyz789"' });
			bucket = createMockBucket({ 'images/abc/default': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.headers.get('ETag')).toBe('"xyz789"');
		});

		it('sets X-Content-Type-Options: nosniff', async () => {
			const r2Obj = createMockR2Object();
			bucket = createMockBucket({ 'images/abc/default': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
		});

		it('exposes image dimensions as headers', async () => {
			const r2Obj = createMockR2Object({
				customMetadata: { width: '800', height: '600' },
			});
			bucket = createMockBucket({ 'images/abc/thumb': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/thumb');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.headers.get('X-Image-Width')).toBe('800');
			expect(res.headers.get('X-Image-Height')).toBe('600');
		});

		it('uses default variant when none specified in URL', async () => {
			const r2Obj = createMockR2Object();
			bucket = createMockBucket({ 'images/abc/default': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc');
			patchRequestHeaders(event, {});

			await handle({ event, resolve });

			expect(bucket.get).toHaveBeenCalledWith('images/abc/default');
		});

		it('uses custom default variant', async () => {
			const r2Obj = createMockR2Object();
			bucket = createMockBucket({ 'images/abc/large': r2Obj });
			const handle = createHandle({ default_variant: 'large' });
			const event = createMockEvent('/cdn/image/abc');
			patchRequestHeaders(event, {});

			await handle({ event, resolve });

			expect(bucket.get).toHaveBeenCalledWith('images/abc/large');
		});
	});

	describe('Content-Disposition for originals', () => {
		it('sets Content-Disposition for original variant with filename', async () => {
			const r2Obj = createMockR2Object({
				customMetadata: {
					width: '4000',
					height: '3000',
					'original-filename': 'vacation-photo.jpg',
				},
			});
			bucket = createMockBucket({ 'images/abc/original': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/original');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.headers.get('Content-Disposition')).toBe(
				`inline; filename="vacation-photo.jpg"; filename*=UTF-8''vacation-photo.jpg`,
			);
		});

		it('gives non-ASCII names an ASCII fallback plus an RFC 5987 filename*', async () => {
			const r2Obj = createMockR2Object({
				customMetadata: { 'original-filename': 'Fötó "beach"\\.jpg' },
			});
			bucket = createMockBucket({ 'images/abc/original': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/original');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.headers.get('Content-Disposition')).toBe(
				`inline; filename="F_t_ _beach__.jpg"; filename*=UTF-8''F%C3%B6t%C3%B3%20%22beach%22%5C.jpg`,
			);
		});

		it('does not set Content-Disposition for non-original variants', async () => {
			const r2Obj = createMockR2Object({
				customMetadata: { width: '800', height: '600' },
			});
			bucket = createMockBucket({ 'images/abc/default': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.headers.get('Content-Disposition')).toBeNull();
		});
	});

	describe('conditional requests (ETag / 304)', () => {
		it('returns 304 when If-None-Match matches ETag', async () => {
			const r2Obj = createMockR2Object({ httpEtag: '"abc123"' });
			bucket = createMockBucket({ 'images/abc/default': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, { 'if-none-match': '"abc123"' });

			const res = await handle({ event, resolve });

			expect(res.status).toBe(304);
			expect(res.headers.get('ETag')).toBe('"abc123"');
			// One conditional R2 read, not a HEAD followed by a GET
			expect(bucket.get).toHaveBeenCalledTimes(1);
			expect(bucket.get).toHaveBeenCalledWith('images/abc/default', {
				onlyIf: { etagDoesNotMatch: 'abc123' },
			});
			expect(bucket.head).not.toHaveBeenCalled();
		});

		it('passes R2 a plain conditional, never the request Headers', async () => {
			// A Headers instance cannot cross the platform proxy that serves R2
			// in `vite dev` and prerendering ("Cannot stringify arbitrary non-POJOs").
			bucket = createMockBucket({ 'images/abc/default': createMockR2Object() });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {
				'if-none-match': 'W/"abc123"',
				'if-modified-since': 'Wed, 21 Oct 2015 07:28:00 GMT',
			});

			await handle({ event, resolve });

			const only_if = bucket.get.mock.calls[0][1].onlyIf;
			expect(Object.getPrototypeOf(only_if)).toBe(Object.prototype);
			// If-None-Match wins over If-Modified-Since
			expect(only_if).toEqual({ etagDoesNotMatch: 'abc123' });
		});

		it('reads without a condition when the request has none', async () => {
			bucket = createMockBucket({ 'images/abc/default': createMockR2Object() });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.status).toBe(200);
			expect(bucket.get).toHaveBeenCalledWith('images/abc/default');
		});

		it('turns date preconditions into whole-second upload bounds', async () => {
			bucket = createMockBucket({ 'images/abc/default': createMockR2Object() });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {
				'if-modified-since': 'Wed, 21 Oct 2015 07:28:00 GMT',
				'if-unmodified-since': 'Thu, 22 Oct 2015 07:28:00 GMT',
			});

			await handle({ event, resolve });

			expect(bucket.get.mock.calls[0][1].onlyIf).toEqual({
				uploadedAfter: new Date('2015-10-21T07:28:00Z'),
				uploadedBefore: new Date('2015-10-22T07:28:00Z'),
				secondsGranularity: true,
			});
		});

		it('skips an etag list or a wildcard instead of guessing', async () => {
			bucket = createMockBucket({ 'images/abc/default': createMockR2Object() });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, { 'if-none-match': '"a", "b"', 'if-match': '*' });

			const res = await handle({ event, resolve });

			expect(res.status).toBe(200);
			expect(bucket.get).toHaveBeenCalledWith('images/abc/default');
		});

		it('returns 412 when an If-Match precondition fails', async () => {
			const r2Obj = createMockR2Object();
			bucket = createMockBucket({ 'images/abc/default': r2Obj });
			// R2 answers a failed precondition with the object minus its body
			bucket.get.mockImplementationOnce(async () => {
				const { body: _body, ...without_body } = r2Obj;
				return without_body;
			});
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, { 'if-match': '"other"' });

			const res = await handle({ event, resolve });

			expect(res.status).toBe(412);
		});

		it('serves full response when If-None-Match does not match', async () => {
			const r2Obj = createMockR2Object({ httpEtag: '"abc123"' });
			bucket = createMockBucket({ 'images/abc/default': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, { 'if-none-match': '"old-etag"' });

			const res = await handle({ event, resolve });

			expect(res.status).toBe(200);
		});
	});

	describe('a picture that is still being processed', () => {
		const upload = (age_ms = 0) => ({ uploaded: new Date(Date.now() - age_ms) });

		beforeEach(() => {
			vi.useFakeTimers();
		});
		afterEach(() => {
			vi.useRealTimers();
		});

		function request(objects: Record<string, any>) {
			bucket = createMockBucket();
			bucket.get.mockImplementation(async (key: string) => objects[key] ?? null);
			bucket.head.mockImplementation(async (key: string) => objects[key] ?? null);
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {});
			return createHandle()({ event, resolve });
		}

		it('waits for it instead of answering 404', async () => {
			const objects: Record<string, any> = { 'images-raw/abc': upload() };
			const response = request(objects);
			setTimeout(() => (objects['images/abc/default'] = createMockR2Object()), 7000);

			await vi.advanceTimersByTimeAsync(8000);
			const res = await response;

			expect(res.status).toBe(200);
			expect(res.headers.get('Content-Type')).toBe('image/avif');
			expect(res.headers.get('Cache-Control')).toContain('immutable');
		});

		it('finds a picture that was finished between the two lookups', async () => {
			const objects: Record<string, any> = {};
			bucket = createMockBucket();
			// The first look finds nothing; by the second the picture is there and
			// its upload already deleted
			bucket.get.mockResolvedValueOnce(null).mockResolvedValueOnce(createMockR2Object());
			bucket.head.mockImplementation(async (key: string) => objects[key] ?? null);
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {});

			expect((await createHandle()({ event, resolve })).status).toBe(200);
		});

		it('stops waiting when the upload is gone', async () => {
			const objects: Record<string, any> = { 'images-raw/abc': upload() };
			const response = request(objects);
			setTimeout(() => delete objects['images-raw/abc'], 3000);

			await vi.advanceTimersByTimeAsync(4000);

			expect((await response).status).toBe(404);
		});

		it('gives up after a minute', async () => {
			let status: number | undefined;
			void request({ 'images-raw/abc': upload() }).then((res) => (status = res.status));

			await vi.advanceTimersByTimeAsync(58_000);
			expect(status).toBeUndefined();
			await vi.advanceTimersByTimeAsync(4000);
			expect(status).toBe(404);
		});

		it('does not wait for an old upload that never finished', async () => {
			const res = await request({ 'images-raw/abc': upload(11 * 60_000) });

			expect(res.status).toBe(404);
		});
	});

	describe('404 placeholder', () => {
		it('returns SVG placeholder for missing image', async () => {
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/nonexistent/default');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.status).toBe(404);
			expect(res.headers.get('Content-Type')).toBe('image/svg+xml');
			expect(res.headers.get('Cache-Control')).toBe('no-cache');
			const body = await res.text();
			expect(body).toContain('Image not found');
		});

		it('returns custom placeholder SVG', async () => {
			const customSvg = '<svg><text>Custom</text></svg>';
			const handle = createHandle({ placeholder: customSvg });
			const event = createMockEvent('/cdn/image/nonexistent/default');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.status).toBe(404);
			const body = await res.text();
			expect(body).toBe(customSvg);
		});

		it('returns 404 for malformed paths (empty id)', async () => {
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.status).toBe(404);
		});

		it('returns 404 for path traversal attempts', async () => {
			const handle = createHandle();
			// Use an id containing ".." (URL constructor normalizes /../ but not embedded ..)
			const event = createMockEvent('/cdn/image/..secret/default');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.status).toBe(404);
		});
	});

	describe('R2 key construction', () => {
		it('uses default prefix "images"', async () => {
			bucket = createMockBucket();
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/thumb');
			patchRequestHeaders(event, {});

			await handle({ event, resolve });

			expect(bucket.get).toHaveBeenCalledWith('images/abc/thumb');
		});

		it('never reads the raw-upload prefix', async () => {
			bucket = createMockBucket({
				'images-raw/abc': createMockR2Object({ uploaded: new Date(0) }),
			});
			const handle = createHandle();
			for (const pathname of ['/cdn/image/abc', '/cdn/image/abc/original']) {
				const event = createMockEvent(pathname);
				patchRequestHeaders(event, {});

				const res = await handle({ event, resolve });

				expect(res.status).toBe(404);
			}
			for (const [key] of bucket.get.mock.calls) {
				expect(key).toMatch(/^images\/abc\//);
			}
		});

		it('uses custom prefix', async () => {
			bucket = createMockBucket();
			const handle = createHandle({ prefix: 'media/photos' });
			const event = createMockEvent('/cdn/image/abc/thumb');
			patchRequestHeaders(event, {});

			await handle({ event, resolve });

			expect(bucket.get).toHaveBeenCalledWith('media/photos/abc/thumb');
		});
	});

	describe('content-type allow-list', () => {
		for (const content_type of [
			'text/html',
			'application/octet-stream',
			'application/xhtml+xml',
			'application/pdf',
			'image/heic',
			'image/tiff',
			'',
		]) {
			it(`serves a stored '${content_type || '(none)'}' object as an octet-stream download`, async () => {
				const r2Obj = createMockR2Object({
					httpMetadata: { contentType: content_type },
					customMetadata: { 'original-filename': 'IMG_0001.heic' },
				});
				bucket = createMockBucket({ 'images/abc/original': r2Obj });
				const handle = createHandle();
				const event = createMockEvent('/cdn/image/abc/original');
				patchRequestHeaders(event, {});

				const res = await handle({ event, resolve });

				expect(res.status).toBe(200);
				expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
				expect(res.headers.get('Content-Disposition')).toBe(
					`attachment; filename="IMG_0001.heic"; filename*=UTF-8''IMG_0001.heic`,
				);
				expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
				expect(res.headers.get('Content-Security-Policy')).toBeNull();
			});
		}

		it('sends a download without a stored filename as a bare attachment', async () => {
			const r2Obj = createMockR2Object({ httpMetadata: { contentType: 'image/tiff' } });
			bucket = createMockBucket({ 'images/abc/large': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/large');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.status).toBe(200);
			expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
			expect(res.headers.get('Content-Disposition')).toBe('attachment');
		});

		it('does not answer a conditional request for a download with 304', async () => {
			const r2Obj = createMockR2Object({
				httpEtag: '"html"',
				httpMetadata: { contentType: 'text/html' },
			});
			bucket = createMockBucket({ 'images/abc/original': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/original');
			patchRequestHeaders(event, { 'if-none-match': '"html"' });

			const res = await handle({ event, resolve });

			expect(res.status).toBe(200);
			expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
			expect(res.headers.get('Content-Disposition')).toBe('attachment');
		});

		it('serves every image type the pipeline produces', async () => {
			for (const content_type of [
				'image/jpeg',
				'image/png',
				'image/webp',
				'image/avif',
				'image/gif',
				'image/svg+xml',
			]) {
				const r2Obj = createMockR2Object({ httpMetadata: { contentType: content_type } });
				bucket = createMockBucket({ 'images/abc/default': r2Obj });
				const handle = createHandle();
				const event = createMockEvent('/cdn/image/abc/default');
				patchRequestHeaders(event, {});

				const res = await handle({ event, resolve });

				expect(res.status, content_type).toBe(200);
				expect(res.headers.get('Content-Type')).toBe(content_type);
			}
		});
	});

	describe('SVG responses', () => {
		const SVG_CSP =
			"default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";

		it('sends a sandboxing Content-Security-Policy with every SVG', async () => {
			const r2Obj = createMockR2Object({
				httpMetadata: { contentType: 'image/svg+xml; charset=utf-8' },
			});
			bucket = createMockBucket({ 'images/abc/original': r2Obj });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/original');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.status).toBe(200);
			expect(res.headers.get('Content-Type')).toBe('image/svg+xml');
			expect(res.headers.get('Content-Security-Policy')).toBe(SVG_CSP);
		});

		it('sends the same policy with the SVG 404 placeholder', async () => {
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/missing/default');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.status).toBe(404);
			expect(res.headers.get('Content-Security-Policy')).toBe(SVG_CSP);
		});

		it('does not send the SVG policy with raster images', async () => {
			bucket = createMockBucket({ 'images/abc/default': createMockR2Object() });
			const handle = createHandle();
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {});

			const res = await handle({ event, resolve });

			expect(res.headers.get('Content-Security-Policy')).toBeNull();
		});
	});

	describe('when storage fails', () => {
		it("logs the error and doesn't send its text or let it be cached", async () => {
			const log = vi.spyOn(console, 'error').mockImplementation(() => {});
			const failure = new Error('get: We encountered an internal error (10001)');
			bucket = {
				get: vi.fn(async () => {
					throw failure;
				}),
			} as never;
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {});

			const res = await createHandle()({ event, resolve });

			expect(res.status).toBe(500);
			expect(res.headers.get('Cache-Control')).toBe('no-store');
			expect(await res.json()).toEqual({
				status: 500,
				message: 'Something went wrong on our side. Try again in a moment.',
			});
			expect(log).toHaveBeenCalledWith('[@delightstack/images]', failure);
			log.mockRestore();
		});

		it('answers with a 4xx that `bucket()` throws, and leaves its redirects to SvelteKit', async () => {
			const event = createMockEvent('/cdn/image/abc/default');
			patchRequestHeaders(event, {});
			const refuse = createImageHandle({
				bucket: () => {
					throw DelightError.notFound('No such library');
				},
			});
			const res = await refuse({ event, resolve });
			expect(res.status).toBe(404);
			expect(await res.json()).toMatchObject({ message: 'No such library' });

			const redirect = { status: 303, location: '/signin' };
			const send_away = createImageHandle({
				bucket: () => {
					throw redirect;
				},
			});
			await expect(send_away({ event, resolve })).rejects.toBe(redirect);
		});
	});
});
