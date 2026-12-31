/**
 * End-to-end integration test: Mode 1
 * upload → alarm → processed → CDN → component
 *
 * Tests the full lifecycle with mocked R2, Container DO, and database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { imageProcessing } from '../src/integration';
import { createImageHandle } from '../src/handle';

// ── Mock R2 Bucket ──────────────────────────────────────────────────────────

function createMockBucket() {
	const store = new Map<
		string,
		{ data: any; httpMetadata?: any; customMetadata?: any; uploaded?: Date }
	>();

	const sizeOf = (data: any): number =>
		data instanceof Blob
			? data.size
			: data instanceof ArrayBuffer || ArrayBuffer.isView(data)
				? data.byteLength
				: String(data).length;

	return {
		_store: store,
		async put(key: string, data: any, options?: any) {
			store.set(key, {
				data,
				httpMetadata: options?.httpMetadata,
				customMetadata: options?.customMetadata,
				uploaded: new Date(),
			});
			return { key, size: sizeOf(data) };
		},
		async get(key: string, options?: { onlyIf?: { etagDoesNotMatch?: string } }) {
			const obj = store.get(key);
			if (!obj) return null;
			// R2 compares the bare etag; the response carries it quoted
			if (options?.onlyIf?.etagDoesNotMatch === `${key}-etag`) {
				return {
					httpEtag: `"${key}-etag"`,
					httpMetadata: obj.httpMetadata ?? {},
					customMetadata: obj.customMetadata ?? {},
				};
			}
			const body =
				obj.data instanceof ArrayBuffer
					? new ReadableStream({
							start(controller) {
								controller.enqueue(new Uint8Array(obj.data));
								controller.close();
							},
						})
					: obj.data;
			return {
				body,
				httpEtag: `"${key}-etag"`,
				httpMetadata: obj.httpMetadata ?? {},
				customMetadata: obj.customMetadata ?? {},
				arrayBuffer: async () =>
					obj.data instanceof ArrayBuffer
						? obj.data
						: new TextEncoder().encode(String(obj.data)).buffer,
			};
		},
		async head(key: string) {
			const obj = store.get(key);
			if (!obj) return null;
			return {
				size: sizeOf(obj.data),
				uploaded: obj.uploaded,
				httpEtag: `"${key}-etag"`,
				httpMetadata: obj.httpMetadata ?? {},
				customMetadata: obj.customMetadata ?? {},
			};
		},
		async delete(key: string) {
			store.delete(key);
		},
	};
}

// ── Mock Container DO ───────────────────────────────────────────────────────

function createMockContainerNamespace(processResult: any) {
	return {
		getByName: vi.fn(() => ({
			process: vi.fn(async () => processResult),
		})),
	};
}

// ── Mock DatabaseServer ─────────────────────────────────────────────────────

let mockIdCounter = 0;

function createMockDb() {
	const records = new Map<string, any>();
	// Like workerd, a past alarm time keeps being reported
	let alarmTime: number | null = null;
	let armed_at: number | null = null;
	const alarm_handlers = new Map<string, () => void | Promise<void>>();

	const storage = {
		getAlarm: vi.fn(async () => alarmTime),
		setAlarm: vi.fn(async (time: number) => {
			alarmTime = time;
		}),
	};

	return {
		_records: records,
		ctx: { storage },
		// `DatabaseServer.armAlarm`'s rule: a time this instance armed that hasn't
		// fired stays; otherwise a pending alarm that fires sooner stays, and one
		// at or before now is stale and counts as none
		armAlarm: vi.fn(async (at: number) => {
			if (armed_at !== null && armed_at <= at) return;
			const pending = await storage.getAlarm();
			if (pending !== null && pending > Date.now() && pending <= at) return;
			await storage.setAlarm(at);
			armed_at = at;
		}),
		registerAlarm(name: string, handler: () => void | Promise<void>) {
			alarm_handlers.set(name, handler);
		},
		// The base `DatabaseServer.alarm()`: the armed time has fired, then every
		// registered handler runs
		async alarm() {
			armed_at = null;
			for (const handler of alarm_handlers.values()) await handler();
		},
		create(table: string, data: any) {
			const id = `mock_${++mockIdCounter}_${Date.now()}`;
			const now = new Date().toISOString();
			const record = { ...data, id, created_at: now, updated_at: now };
			records.set(id, record);
			return record;
		},
		get(table: string, id: string) {
			const record = records.get(id);
			if (!record) throw { status: 404, message: 'image not found' };
			return record;
		},
		update(table: string, id: string, updates: any) {
			const existing = records.get(id);
			if (!existing) throw { status: 404, message: 'image not found' };
			const updated = { ...existing, ...updates, updated_at: new Date().toISOString() };
			records.set(id, updated);
			return updated;
		},
		delete(table: string, id: string) {
			records.delete(id);
		},
		exec(sql: string, ...bindings: any[]) {
			if (sql.includes('processing_status')) {
				// Match quoted status values to avoid false matches (e.g. 'processing' in 'processing_status')
				const matchStatuses: string[] = [];
				if (sql.includes("'pending'")) matchStatuses.push('pending');
				if (sql.includes("'processing'")) matchStatuses.push('processing');
				if (sql.includes("'processed'")) matchStatuses.push('processed');
				if (sql.includes("'failed'")) matchStatuses.push('failed');

				if (sql.includes('COUNT(*)')) {
					const count = Array.from(records.values()).filter((r: any) =>
						matchStatuses.includes(r.processing_status),
					).length;
					return [{ count }];
				}
				let rows = Array.from(records.values()).filter((r: any) =>
					matchStatuses.includes(r.processing_status),
				);
				// The retry wait: a pending row's `_processing.next_attempt_at`, else 0
				if (sql.includes('next_attempt_at')) {
					const dueAt = (r: any): number => {
						if (r.processing_status !== 'pending' || !r._processing) return 0;
						return JSON.parse(r._processing).next_attempt_at ?? 0;
					};
					if (sql.includes('<= ?')) rows = rows.filter((r) => dueAt(r) <= bindings[0]);
					if (sql.includes('ORDER BY due_at')) {
						rows = rows
							.map((r) => ({ ...r, due_at: dueAt(r) }))
							.sort((a, b) => a.due_at - b.due_at);
					}
				}
				return rows;
			}
			return [];
		},
	};
}

// ── Fake processing result (what the container would return) ────────────────

const FAKE_PROCESS_RESULT = {
	metadata: {
		file_name: 'photo.jpg',
		file_extension: 'jpg',
		mime_type: 'image/jpeg',
		file_size: 512000,
		width: 3000,
		height: 2000,
		aspect_ratio: 1.5,
		has_transparency: false,
		is_animated: false,
		frame_count: 1,
		color_space: 'srgb',
		bit_depth: 8,
		channels: 3,
		background_color: { l: 0.65, c: 0.04, h: 210 },
		background_color_css: 'oklch(0.65 0.04 210)',
		accent_color: { l: 0.55, c: 0.2, h: 30 },
		accent_color_css: 'oklch(0.55 0.2 30)',
		luminance: 0.65,
		date_taken: '2025-12-25T10:30:00.000Z',
		gps_latitude: null,
		gps_longitude: null,
		exif_orientation: 1,
		has_icc_profile: true,
	},
	thumbhash: 'YTkGJwaRhWUIt4lEBHhYSJdwcIA=',
	variants: [
		{
			name: 'default',
			mime_type: 'image/avif',
			width: 2048,
			height: 1365,
			file_size: 95000,
			is_animated: false,
			fit: 'inside',
			watermarked: false,
			data: new ArrayBuffer(95000),
		},
		{
			name: 'thumbnail',
			mime_type: 'image/avif',
			width: 640,
			height: 427,
			file_size: 25000,
			is_animated: false,
			fit: 'cover',
			watermarked: false,
			data: new ArrayBuffer(25000),
		},
	],
};

describe('Mode 1: upload → alarm → processed → CDN', () => {
	let bucket: any;
	let db: any;
	let containerNs: any;
	let images: ReturnType<typeof imageProcessing>;

	beforeEach(() => {
		mockIdCounter = 0;
		bucket = createMockBucket();
		containerNs = createMockContainerNamespace(FAKE_PROCESS_RESULT);
		db = createMockDb();

		images = imageProcessing(db, {
			container: () => containerNs,
			bucket: () => bucket,
		});
	});

	it('full lifecycle: upload → processAlarm → CDN serve', async () => {
		// ── Step 1: Upload ──────────────────────────────────────────────────
		const file = new File(['fake image data'], 'photo.jpg', {
			type: 'image/jpeg',
		});
		const record = await images.upload(file, {
			alt_text: 'Beach sunset',
		});

		// Verify pending record was created
		expect(record.processing_status).toBe('pending');
		expect(record.file_name).toBe('photo.jpg');
		expect(record.alt_text).toBe('Beach sunset');
		expect(record.id).toBeTruthy();

		// The raw upload waits outside the served tree, untyped
		const rawUpload = bucket._store.get(`images-raw/${record.id}`);
		expect(rawUpload).toBeTruthy();
		expect(rawUpload.httpMetadata.contentType).toBe('application/octet-stream');
		expect(bucket._store.has(`images/${record.id}/original`)).toBe(false);

		// Verify alarm was scheduled
		expect(db.ctx.storage.setAlarm).toHaveBeenCalled();

		// ── Step 2: Process Alarm ───────────────────────────────────────────
		await images.processAlarm();

		// Verify container was called
		expect(containerNs.getByName).toHaveBeenCalledWith('image-processor');

		// Verify record was updated to 'processed'
		const processed = db._records.get(record.id);
		expect(processed.processing_status).toBe('processed');
		expect(processed.thumbhash).toBe('YTkGJwaRhWUIt4lEBHhYSJdwcIA=');
		expect(processed.width).toBe(3000);
		expect(processed.height).toBe(2000);
		expect(processed.background_color).toEqual({ l: 0.65, c: 0.04, h: 210 });
		expect(processed.accent_color).toEqual({ l: 0.55, c: 0.2, h: 30 });
		expect(processed.luminance).toBe(0.65);
		expect(processed.mime_type).toBe('image/jpeg');
		expect(processed.gps).toBeNull();

		// Verify variants
		expect(processed.variants).toHaveLength(2);
		expect(processed.variants[0].name).toBe('default');
		expect(processed.variants[0].width).toBe(2048);
		expect(processed.variants[1].name).toBe('thumbnail');
		expect(processed.variants[1].width).toBe(640);

		// Verify variants were written to R2
		expect(bucket._store.has(`images/${record.id}/default`)).toBe(true);
		expect(bucket._store.has(`images/${record.id}/thumbnail`)).toBe(true);

		// keep_original without a compressed original keeps the upload itself,
		// typed by the format the pipeline detected; the raw copy is gone
		const kept = bucket._store.get(`images/${record.id}/original`);
		expect(kept.httpMetadata.contentType).toBe('image/jpeg');
		expect(kept.customMetadata['original-filename']).toBe('photo.jpg');
		expect(bucket._store.has(`images-raw/${record.id}`)).toBe(false);

		// ── Step 3: CDN Serve ───────────────────────────────────────────────
		const handle = createImageHandle({
			bucket: () => bucket,
		});

		const resolve = vi.fn();
		const event = {
			url: new URL(`http://localhost/cdn/image/${record.id}/default`),
			request: {
				headers: {
					get: () => null,
				},
			},
		};

		const res = await handle({ event, resolve });

		expect(res.status).toBe(200);
		expect(res.headers.get('Content-Type')).toBe('image/avif');
		expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
		expect(res.headers.get('X-Image-Width')).toBe('2048');
		expect(res.headers.get('X-Image-Height')).toBe('1365');
	});

	it('upload creates a record with correct initial state', async () => {
		const data = new Uint8Array([1, 2, 3]).buffer;
		const record = await images.upload(data, {
			file_name: 'test.png',
		});

		expect(record.processing_status).toBe('pending');
		expect(record.file_name).toBe('test.png');
		expect(record.width).toBeNull();
		expect(record.height).toBeNull();
		expect(record.thumbhash).toBeNull();
		expect(record.variants).toBeNull();
	});

	it('an upload pulls a later alarm (another subsystem’s) forward to now', async () => {
		// A host's daily sweep holds the one alarm slot for tomorrow.
		const tomorrow = Date.now() + 24 * 60 * 60 * 1000;
		await db.ctx.storage.setAlarm(tomorrow);

		await images.upload(new File(['data'], 'photo.jpg', { type: 'image/jpeg' }));

		expect(await db.ctx.storage.getAlarm()).toBeLessThanOrEqual(Date.now());
	});

	it('a failed attempt re-arms even when a later alarm holds the slot', async () => {
		const failing = {
			getByName: vi.fn(() => ({
				process: vi.fn(async () => {
					throw Object.assign(new Error('down'), { code: 'CONTAINER_UNAVAILABLE' });
				}),
			})),
		};
		images = imageProcessing(db, {
			container: () => failing,
			bucket: () => bucket,
		});
		await images.upload(new File(['data'], 'photo.jpg', { type: 'image/jpeg' }));

		// Inside the tick, an earlier handler armed tomorrow's sweep.
		await db.ctx.storage.setAlarm(Date.now() + 24 * 60 * 60 * 1000);
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			await db.alarm();
			// Armed for the end of the first retry wait, not tomorrow
			expect(await db.ctx.storage.getAlarm()).toBe(Date.now() + 10_000);
		} finally {
			vi.useRealTimers();
		}
	});

	it('a later retry never pushes back an earlier alarm another subsystem set', async () => {
		const failing = {
			getByName: vi.fn(() => ({
				process: vi.fn(async () => {
					throw Object.assign(new Error('down'), { code: 'CONTAINER_UNAVAILABLE' });
				}),
			})),
		};
		images = imageProcessing(db, {
			container: () => failing,
			bucket: () => bucket,
		});
		await images.upload(new File(['data'], 'photo.jpg', { type: 'image/jpeg' }));
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			const soon = Date.now() + 2_000;
			await db.ctx.storage.setAlarm(soon);
			await images.processAlarm();
			expect(await db.ctx.storage.getAlarm()).toBe(soon);
		} finally {
			vi.useRealTimers();
		}
	});

	it('a retry’s future time does not move an alarm another subsystem armed for now', async () => {
		// A subsystem whose handler runs before the images one in the same tick
		// and has more work right away (a search rebuild, say)
		db = createMockDb();
		db.registerAlarm('search_rebuild', () => db.armAlarm(Date.now()));
		const failing = {
			getByName: vi.fn(() => ({
				process: vi.fn(async () => {
					throw Object.assign(new Error('down'), { code: 'CONTAINER_UNAVAILABLE' });
				}),
			})),
		};
		images = imageProcessing(db, {
			container: () => failing,
			bucket: () => bucket,
		});
		await images.upload(new File(['data'], 'photo.jpg', { type: 'image/jpeg' }));
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			const now = Date.now();
			await db.alarm();
			// The "now" reads back as past already; it is still not abandoned
			expect(db.armAlarm).toHaveBeenLastCalledWith(now + 10_000);
			expect(await db.ctx.storage.getAlarm()).toBe(now);
		} finally {
			vi.useRealTimers();
		}
	});

	it('arms through the database: now for an upload or retry(), the wait’s end after a failure', async () => {
		const failing = {
			getByName: vi.fn(() => ({
				process: vi.fn(async () => {
					throw Object.assign(new Error('down'), { code: 'CONTAINER_UNAVAILABLE' });
				}),
			})),
		};
		images = imageProcessing(db, {
			container: () => failing,
			bucket: () => bucket,
		});
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			const now = Date.now();
			const record = await images.upload(
				new File(['data'], 'photo.jpg', { type: 'image/jpeg' }),
			);
			await images.processAlarm();
			await images.retry(record.id);
			expect(db.armAlarm.mock.calls).toEqual([[now], [now + 10_000], [now]]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('waits 10 s, 20 s, then 40 s before trying a failed picture again', async () => {
		let calls = 0;
		const failing = {
			getByName: vi.fn(() => ({
				process: vi.fn(async () => {
					calls++;
					throw Object.assign(new Error('rolling out'), {
						code: 'CONTAINER_UNAVAILABLE',
					});
				}),
			})),
		};
		images = imageProcessing(db, {
			container: () => failing,
			bucket: () => bucket,
		});
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			const record = await images.upload(
				new File(['data'], 'photo.jpg', { type: 'image/jpeg' }),
			);
			await db.alarm();
			expect(calls).toBe(1);

			for (const wait of [10_000, 20_000, 40_000]) {
				const failed_at = Date.now();
				const proc = JSON.parse(db._records.get(record.id)._processing);
				expect(proc.next_attempt_at).toBe(failed_at + wait);
				expect(await db.ctx.storage.getAlarm()).toBe(failed_at + wait);

				// An alarm that fires early (another subsystem's) leaves it waiting
				const tries = calls;
				vi.setSystemTime(failed_at + wait - 1);
				await db.alarm();
				expect(calls).toBe(tries);
				expect(db._records.get(record.id).processing_status).toBe('pending');

				vi.setSystemTime(failed_at + wait);
				await db.alarm();
				expect(calls).toBe(tries + 1);
			}
			expect(calls).toBe(4);
		} finally {
			vi.useRealTimers();
		}
	});

	it('processAlarm handles missing R2 original gracefully', async () => {
		// Upload but then delete the original from R2
		const file = new File(['data'], 'test.jpg', { type: 'image/jpeg' });
		const record = await images.upload(file);

		// Remove from R2 before processing
		bucket._store.delete(`images-raw/${record.id}`);

		// processAlarm should delete the record
		await images.processAlarm();

		expect(db._records.has(record.id)).toBe(false);
	});

	it('processAlarm tries a transient failure again, then marks failed after max retries', async () => {
		// Use a container that always throws
		const errorContainer = {
			getByName: vi.fn(() => ({
				process: vi.fn(async () => {
					const err = new Error('Processing failed');
					(err as any).code = 'PROCESSING_TIMEOUT';
					throw err;
				}),
			})),
		};

		images = imageProcessing(db, {
			container: () => errorContainer,
			bucket: () => bucket,
		});

		const file = new File(['data'], 'bad.jpg', { type: 'image/jpeg' });
		const record = await images.upload(file);

		// First failure: should retry (status → pending with retry_count in _processing)
		await images.processAlarm();
		let updated = db._records.get(record.id);
		expect(updated.processing_status).toBe('pending');
		expect(updated.error_code).toBe('PROCESSING_TIMEOUT');
		expect(JSON.parse(updated._processing).retry_count).toBe(1);

		// Exhaust retries (MAX_RETRIES = 5), each after its retry wait
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			for (let i = 1; i < 5; i++) {
				vi.setSystemTime(Date.now() + 10 * 60_000);
				await images.processAlarm();
			}
		} finally {
			vi.useRealTimers();
		}

		updated = db._records.get(record.id);
		expect(updated.processing_status).toBe('failed');
		expect(updated.error_code).toBe('PROCESSING_TIMEOUT');
		expect(JSON.parse(updated._processing).next_attempt_at).toBeUndefined();
	});

	it('retry resets a failed image to pending with a fresh retry budget', async () => {
		// Directly create a failed record whose upload is still stored
		db._records.set('fail1', {
			id: 'fail1',
			base_path: '/images',
			processing_status: 'failed',
			error_code: 'INTERNAL_ERROR',
			_processing: JSON.stringify({ keep_original: true, retry_count: 5 }),
		});
		bucket._store.set('images-raw/fail1', { data: new ArrayBuffer(8) });

		await images.retry('fail1');

		const updated = db._records.get('fail1');
		expect(updated.processing_status).toBe('pending');
		expect(updated.error_code).toBeNull();
		expect(JSON.parse(updated._processing).retry_count).toBe(0);
		expect(JSON.parse(updated._processing).keep_original).toBe(true);
	});

	it('a retried image gets the full number of attempts again', async () => {
		let calls = 0;
		const flakyContainer = {
			getByName: vi.fn(() => ({
				process: vi.fn(async () => {
					calls++;
					throw Object.assign(new Error('down'), { code: 'CONTAINER_UNAVAILABLE' });
				}),
			})),
		};
		images = imageProcessing(db, {
			container: () => flakyContainer,
			bucket: () => bucket,
		});
		const record = await images.upload(new File(['x'], 'a.jpg', { type: 'image/jpeg' }));
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			for (let i = 0; i < 5; i++) {
				await images.processAlarm();
				vi.setSystemTime(Date.now() + 10 * 60_000);
			}
			expect(db._records.get(record.id).processing_status).toBe('failed');
			// A transient failure keeps the upload so it can be retried
			expect(bucket._store.has(`images-raw/${record.id}`)).toBe(true);

			// Even with a retry wait still running, retry() tries again at once
			const failing_record = db._records.get(record.id);
			db._records.set(record.id, {
				...failing_record,
				_processing: JSON.stringify({
					...JSON.parse(failing_record._processing),
					next_attempt_at: Date.now() + 60_000,
				}),
			});
			await images.retry(record.id);
			await images.processAlarm();
		} finally {
			vi.useRealTimers();
		}

		const updated = db._records.get(record.id);
		expect(updated.processing_status).toBe('pending');
		expect(JSON.parse(updated._processing).retry_count).toBe(1);
		expect(calls).toBe(6);
	});

	it('retry refuses when the upload is no longer stored', async () => {
		db._records.set('gone1', {
			id: 'gone1',
			base_path: '/images',
			processing_status: 'failed',
			error_code: 'UNSUPPORTED_FORMAT',
		});

		await expect(images.retry('gone1')).rejects.toMatchObject({
			status: 404,
			code: 'FILE_NOT_FOUND',
		});
		expect(db._records.get('gone1').processing_status).toBe('failed');
	});

	it('delete removes record and all R2 objects', async () => {
		// Set up a fully processed image
		const id = 'del1';
		db._records.set(id, {
			id,
			base_path: '/images',
			processing_status: 'processed',
			variants: JSON.stringify([
				{ name: 'default', width: 2048, height: 1365 },
				{ name: 'thumbnail', width: 640, height: 427 },
			]),
		});
		bucket._store.set(`images/${id}/original`, { data: 'orig' });
		bucket._store.set(`images/${id}/default`, { data: 'def' });
		bucket._store.set(`images/${id}/thumbnail`, { data: 'thumb' });
		bucket._store.set(`images-raw/${id}`, { data: 'raw' });

		await images.delete(id);

		// Record should be gone
		expect(db._records.has(id)).toBe(false);
		// All R2 objects should be gone
		expect(bucket._store.has(`images/${id}/original`)).toBe(false);
		expect(bucket._store.has(`images/${id}/default`)).toBe(false);
		expect(bucket._store.has(`images/${id}/thumbnail`)).toBe(false);
		expect(bucket._store.has(`images-raw/${id}`)).toBe(false);
	});

	it('getStatus returns the current record', () => {
		db._records.set('status1', {
			id: 'status1',
			processing_status: 'processed',
		});

		const result = images.getStatus('status1');
		expect(result).toEqual({
			id: 'status1',
			processing_status: 'processed',
		});
	});

	it('getStatus returns null for missing image', () => {
		const result = images.getStatus('nonexistent');
		expect(result).toBeNull();
	});

	it('CDN returns 404 placeholder for unprocessed image', async () => {
		const handle = createImageHandle({ bucket: () => bucket });
		const resolve = vi.fn();
		const event = {
			url: new URL('http://localhost/cdn/image/pending-id/default'),
			request: { headers: { get: () => null } },
		};

		const res = await handle({ event, resolve });

		expect(res.status).toBe(404);
		expect(res.headers.get('Cache-Control')).toBe('no-cache');
		const body = await res.text();
		expect(body).toContain('Image not found');
	});

	it('CDN returns 304 for conditional request with matching ETag', async () => {
		// Put a variant in the bucket
		await bucket.put('images/abc/default', new ArrayBuffer(100), {
			httpMetadata: { contentType: 'image/avif' },
			customMetadata: { width: '1920', height: '1080' },
		});

		const handle = createImageHandle({ bucket: () => bucket });
		const resolve = vi.fn();
		const event = {
			url: new URL('http://localhost/cdn/image/abc/default'),
			request: {
				headers: {
					get: (name: string) =>
						name === 'If-None-Match' ? '"images/abc/default-etag"' : null,
				},
			},
		};

		const res = await handle({ event, resolve });

		expect(res.status).toBe(304);
	});
});

describe('Mode 1: raw uploads, size limits, and avatar defaults', () => {
	let bucket: any;
	let db: any;

	function cdnRequest(path: string) {
		return {
			url: new URL(`http://localhost/cdn/image/${path}`),
			request: { headers: { get: () => null } },
		};
	}

	function failingContainer(code: string) {
		return {
			getByName: vi.fn(() => ({
				process: vi.fn(async () => {
					throw Object.assign(new Error(code), { code });
				}),
			})),
		};
	}

	beforeEach(() => {
		mockIdCounter = 0;
		bucket = createMockBucket();
		db = createMockDb();
	});

	it.each([
		'CORRUPTED_FILE',
		'UNSUPPORTED_FORMAT',
		'DIMENSIONS_TOO_LARGE',
		'TOO_MANY_FRAMES',
		'SVG_MALICIOUS',
	])('%s fails at once, since the file will not change', async (code) => {
		const container = failingContainer(code);
		const images = imageProcessing(db, {
			container: () => container as never,
			bucket: () => bucket,
		});
		const record = await images.upload(new File(['data'], 'bad.jpg'));
		await images.processAlarm();
		expect(db._records.get(record.id)).toMatchObject({
			processing_status: 'failed',
			error_code: code,
		});
		expect(bucket._store.has(`images-raw/${record.id}`)).toBe(false);
	});

	it('an uploaded HTML file is never served, and is deleted once it fails for good', async () => {
		const images = imageProcessing(db, {
			container: () => failingContainer('UNSUPPORTED_FORMAT'),
			bucket: () => bucket,
		});
		const html = new File(['<script>alert(document.cookie)</script>'], 'x.html', {
			type: 'text/html',
		});
		const record = await images.upload(html);

		const raw = bucket._store.get(`images-raw/${record.id}`);
		expect(raw.httpMetadata.contentType).toBe('application/octet-stream');

		const handle = createImageHandle({ bucket: () => bucket });
		// Asked for before it is processed, the picture is waited for
		const before = handle({
			event: cdnRequest(`${record.id}/original`),
			resolve: vi.fn(),
		});

		for (let i = 0; i < 5; i++) await images.processAlarm();
		expect((await before).status).toBe(404);

		const failed = db._records.get(record.id);
		expect(failed.processing_status).toBe('failed');
		expect(failed.error_code).toBe('UNSUPPORTED_FORMAT');
		expect(bucket._store.has(`images-raw/${record.id}`)).toBe(false);
		expect(bucket._store.has(`images/${record.id}/original`)).toBe(false);
	});

	it('still processes a pending upload stored at the legacy original key', async () => {
		const containerNs = createMockContainerNamespace(FAKE_PROCESS_RESULT);
		const images = imageProcessing(db, {
			container: () => containerNs,
			bucket: () => bucket,
			keep_original: false,
		});
		const legacy_bytes = new ArrayBuffer(16);
		db._records.set('legacy1', {
			id: 'legacy1',
			base_path: '/images',
			file_name: 'old.jpg',
			processing_status: 'pending',
			_processing: JSON.stringify({ keep_original: false, compress_original: true }),
		});
		bucket._store.set('images/legacy1/original', {
			data: legacy_bytes,
			httpMetadata: { contentType: 'text/html' },
		});

		await images.processAlarm();

		const stub = containerNs.getByName.mock.results[0].value;
		expect(stub.process.mock.calls[0][0]).toBe(legacy_bytes);
		expect(db._records.get('legacy1').processing_status).toBe('processed');
		// keep_original: false clears the legacy upload once processed
		expect(bucket._store.has('images/legacy1/original')).toBe(false);
		expect(bucket._store.has('images/legacy1/default')).toBe(true);
	});

	it('keeps the raw upload when the final record update fails, so the retry succeeds', async () => {
		const images = imageProcessing(db, {
			container: () => createMockContainerNamespace(FAKE_PROCESS_RESULT),
			bucket: () => bucket,
			keep_original: false,
		});
		const record = await images.upload(
			new File(['jpeg-bytes'], 'photo.jpg', { type: 'image/jpeg' }),
		);
		const update = db.update;
		let failed_once = false;
		db.update = (table: string, id: string, updates: any) => {
			if (updates.processing_status === 'processed' && !failed_once) {
				failed_once = true;
				throw new Error('write failed');
			}
			return update(table, id, updates);
		};

		await images.processAlarm();

		expect(db._records.get(record.id).processing_status).toBe('pending');
		expect(bucket._store.has(`images-raw/${record.id}`)).toBe(true);

		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			vi.setSystemTime(Date.now() + 10_000);
			await images.processAlarm();
		} finally {
			vi.useRealTimers();
		}

		const processed = db._records.get(record.id);
		expect(processed.processing_status).toBe('processed');
		expect(bucket._store.has(`images/${record.id}/default`)).toBe(true);
		expect(bucket._store.has(`images-raw/${record.id}`)).toBe(false);
	});

	it('refuses an oversized upload before storing or reading anything', async () => {
		const images = imageProcessing(db, {
			container: () => createMockContainerNamespace(FAKE_PROCESS_RESULT),
			bucket: () => bucket,
		});
		const huge = new Blob(['x']);
		Object.defineProperty(huge, 'size', { value: 100 * 1024 * 1024 + 1 });

		await expect(images.upload(huge)).rejects.toMatchObject({
			status: 400,
			code: 'FILE_TOO_LARGE',
		});
		expect(db._records.size).toBe(0);
		expect(bucket._store.size).toBe(0);
	});

	it('removes a streamed upload that turns out to be oversized', async () => {
		const images = imageProcessing(db, {
			container: () => createMockContainerNamespace(FAKE_PROCESS_RESULT),
			bucket: () => bucket,
		});
		const put = bucket.put;
		bucket.put = async (key: string, data: any, options?: any) => {
			await put(key, data, options);
			return { key, size: 100 * 1024 * 1024 + 1 };
		};

		await expect(images.upload(new ReadableStream())).rejects.toMatchObject({
			code: 'FILE_TOO_LARGE',
		});
		expect(db._records.size).toBe(0);
		expect(bucket._store.size).toBe(0);
	});

	it('fails an oversized stored upload without reading its bytes', async () => {
		const containerNs = createMockContainerNamespace(FAKE_PROCESS_RESULT);
		const images = imageProcessing(db, {
			container: () => containerNs,
			bucket: () => bucket,
		});
		const record = await images.upload(new File(['x'], 'big.jpg'));
		const head = bucket.head;
		bucket.head = async (key: string) => {
			const result = await head(key);
			return result && { ...result, size: 100 * 1024 * 1024 + 1 };
		};
		const get = vi.spyOn(bucket, 'get');

		await images.processAlarm();

		const failed = db._records.get(record.id);
		expect(failed.processing_status).toBe('failed');
		expect(failed.error_code).toBe('FILE_TOO_LARGE');
		expect(get).not.toHaveBeenCalled();
		expect(containerNs.getByName).not.toHaveBeenCalled();
		expect(bucket._store.has(`images-raw/${record.id}`)).toBe(false);
	});

	it("avatar uploads leave keep/compress/variants unset so the container's avatar preset applies", async () => {
		const avatarResult = {
			...FAKE_PROCESS_RESULT,
			variants: [FAKE_PROCESS_RESULT.variants[1]],
		};
		const containerNs = createMockContainerNamespace(avatarResult);
		const images = imageProcessing(db, {
			container: () => containerNs,
			bucket: () => bucket,
			variants: [{ name: 'large', max_dimension: 4096, format: 'avif' }],
		});
		const record = await images.upload(new File(['face'], 'me.jpg'), { avatar: true });

		await images.processAlarm();

		const stub = containerNs.getByName.mock.results[0].value;
		const sent = stub.process.mock.calls[0][1];
		expect(sent.avatar).toBe(true);
		expect(sent.keep_original).toBeUndefined();
		expect(sent.compress_original).toBeUndefined();
		expect(sent.variants).toBeUndefined();
		// The preset keeps no original
		expect(bucket._store.has(`images/${record.id}/original`)).toBe(false);
		expect(bucket._store.has(`images-raw/${record.id}`)).toBe(false);
	});

	it('an avatar upload still honours options the caller set', async () => {
		const containerNs = createMockContainerNamespace(FAKE_PROCESS_RESULT);
		const images = imageProcessing(db, {
			container: () => containerNs,
			bucket: () => bucket,
		});
		await images.upload(new File(['face'], 'me.jpg'), {
			avatar: true,
			keep_original: true,
			compress_original: false,
		});

		await images.processAlarm();

		const sent = containerNs.getByName.mock.results[0].value.process.mock.calls[0][1];
		expect(sent.keep_original).toBe(true);
		expect(sent.compress_original).toBe(false);
	});

	it('non-avatar uploads still get the factory defaults', async () => {
		const containerNs = createMockContainerNamespace(FAKE_PROCESS_RESULT);
		const images = imageProcessing(db, {
			container: () => containerNs,
			bucket: () => bucket,
			keep_original: false,
		});
		await images.upload(new File(['x'], 'a.jpg'));

		await images.processAlarm();

		const sent = containerNs.getByName.mock.results[0].value.process.mock.calls[0][1];
		expect(sent.keep_original).toBe(false);
		expect(sent.compress_original).toBe(true);
		expect(sent.strip_original_metadata).toBe(true);
	});

	it('passes strip_original_metadata: false through to the container', async () => {
		const containerNs = createMockContainerNamespace(FAKE_PROCESS_RESULT);
		const images = imageProcessing(db, {
			container: () => containerNs,
			bucket: () => bucket,
			strip_original_metadata: false,
		});
		await images.upload(new File(['x'], 'a.jpg'));

		await images.processAlarm();

		const sent = containerNs.getByName.mock.results[0].value.process.mock.calls[0][1];
		expect(sent.strip_original_metadata).toBe(false);
	});
});

describe('Mode 1: several pictures at once', () => {
	let bucket: any;
	let db: any;

	beforeEach(() => {
		mockIdCounter = 0;
		bucket = createMockBucket();
		db = createMockDb();
	});

	/** Container instances that work until told to finish, and what each was given */
	function heldContainer(isRunning: (name: string) => boolean = () => true) {
		const working: { name: string; bytes: number; finish: () => void }[] = [];
		const calls: string[] = [];
		return {
			working,
			calls,
			getByName: (name: string) => ({
				process(input: ArrayBuffer) {
					calls.push(name);
					if (!isRunning(name)) {
						throw Object.assign(new Error('no instance'), {
							code: 'CONTAINER_UNAVAILABLE',
						});
					}
					return new Promise((resolve) => {
						const job = {
							name,
							bytes: input.byteLength,
							finish: () => {
								working.splice(working.indexOf(job), 1);
								resolve(FAKE_PROCESS_RESULT);
							},
						};
						working.push(job);
					});
				},
			}),
		};
	}

	const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

	async function setup(count: number, options: Record<string, unknown> = {}) {
		const container = heldContainer(options.isRunning as never);
		const images = imageProcessing(db, {
			container: () => container as never,
			bucket: () => bucket,
			...options,
		});
		const ids: string[] = [];
		for (let i = 0; i < count; i++) {
			ids.push((await images.upload(new File(['data'], `${i}.jpg`))).id);
		}
		const statuses = () => ids.map((id) => db._records.get(id)?.processing_status);
		return { container, images, ids, statuses };
	}

	it('works on three by default, each on an instance of its own', async () => {
		const { container, images, statuses } = await setup(5);
		const alarm = images.processAlarm();
		await settle();
		expect(container.working.map((job) => job.name)).toEqual([
			'image-processor',
			'image-processor-2',
			'image-processor-3',
		]);

		// A free instance takes the next picture without waiting for the others
		container.working[1].finish();
		await settle();
		expect(container.working.map((job) => job.name)).toEqual([
			'image-processor',
			'image-processor-3',
			'image-processor-2',
		]);

		while (container.working.length) {
			container.working[0].finish();
			await settle();
		}
		await alarm;
		expect(statuses()).toEqual(Array(5).fill('processed'));
		expect(container.calls).toHaveLength(5);
	});

	it('takes one at a time with `concurrency: 1`', async () => {
		const { container, images } = await setup(3, { concurrency: 1 });
		const alarm = images.processAlarm();
		for (let i = 0; i < 3; i++) {
			await settle();
			expect(container.working.map((job) => job.name)).toEqual(['image-processor']);
			container.working[0].finish();
		}
		await alarm;
	});

	it('never gives the same picture to two alarms', async () => {
		const { container, images, statuses } = await setup(4, { concurrency: 2 });
		const alarms = [images.processAlarm(), images.processAlarm()];
		await settle();
		expect(container.calls).toHaveLength(4);

		// All four are being worked on, so this one has nothing to do: it doesn't
		// mistake them for abandoned ones
		await images.processAlarm();
		expect(statuses()).toEqual(Array(4).fill('processing'));

		for (const job of container.working.slice()) job.finish();
		await Promise.all(alarms);
		expect(statuses()).toEqual(Array(4).fill('processed'));
		expect(container.calls).toHaveLength(4);
	});

	it('finishes on the instances that start, without using up tries', async () => {
		const { container, images, statuses, ids } = await setup(4, {
			isRunning: (name: string) => name === 'image-processor',
		});
		for (let alarm = 0; alarm < 6; alarm++) {
			const running = images.processAlarm();
			await settle();
			while (container.working.length) {
				container.working[0].finish();
				await settle();
			}
			await running;
		}
		expect(statuses()).toEqual(Array(4).fill('processed'));
		expect(ids.every((id) => db._records.get(id).error_code === null)).toBe(true);
	});

	it('takes turns with files too large to hold in memory together', async () => {
		const MB = 1024 * 1024;
		const { container, images } = await setup(0);
		for (const size of [20 * MB, 20 * MB, 5 * MB]) {
			await images.upload(new ArrayBuffer(size));
		}
		const alarm = images.processAlarm();
		await settle();
		expect(container.working.map((job) => job.bytes / MB)).toEqual([20, 5]);
		container.working[0].finish();
		await settle();
		expect(container.working.map((job) => job.bytes / MB)).toEqual([5, 20]);
		for (const job of container.working.slice()) job.finish();
		await alarm;
	});

	it('leaves a picture alone while its file is still being stored', async () => {
		const { images, container } = await setup(0);
		const put = bucket.put;
		let store = () => {};
		bucket.put = (...args: unknown[]) =>
			new Promise((resolve) => (store = () => resolve(put(...args))));
		const upload = images.upload(new File(['data'], 'slow.jpg'));
		await images.processAlarm();
		expect(db._records.size).toBe(1);

		store();
		const record = await upload;
		bucket.put = put;
		const alarm = images.processAlarm();
		await settle();
		container.working[0].finish();
		await alarm;
		expect(db._records.get(record.id).processing_status).toBe('processed');
	});

	it('comes back for pictures an earlier alarm was cut off from', async () => {
		const { container } = await setup(1);
		db._records.set('cut-off', {
			id: 'cut-off',
			base_path: '/images',
			processing_status: 'processing',
		});
		await db.ctx.storage.setAlarm(Date.now() + 60_000);
		const alarm = db.alarm();
		await settle();
		container.working[0].finish();
		await alarm;
		expect(await db.ctx.storage.getAlarm()).toBeLessThanOrEqual(Date.now());
		await db.alarm();
		expect(db._records.get('cut-off').processing_status).toBe('pending');
	});

	it('a picture deleted while it fails stays deleted, and the rest go on', async () => {
		const container = {
			getByName: () => ({
				async process() {
					db._records.delete(ids[0]);
					throw Object.assign(new Error('slow'), { code: 'PROCESSING_TIMEOUT' });
				},
			}),
		};
		const images = imageProcessing(db, {
			container: () => container as never,
			bucket: () => bucket,
		});
		const ids = [(await images.upload(new File(['data'], 'gone.jpg'))).id];
		await images.processAlarm();
		expect(db._records.size).toBe(0);
		expect(bucket._store.size).toBe(0);
	});
});
