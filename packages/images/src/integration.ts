import type {
	VariantConfig,
	ImageProcessingOptions,
	UploadOptions,
	OutputVariant,
	ImageRecord,
	ImageMetadata,
} from './types.js';
import { RESERVED_IMAGE_FIELDS } from './types.js';
import type { ImageProcessorContainer } from './container.js';
import type { Database, DatabaseServer } from '@delightstack/database';
import { DelightError } from '@delightstack/utilities';
import { createError } from './errors.js';

type AnyDatabaseServer = DatabaseServer<Record<string, Database.Table>>;

/**
 * The largest input any format may be (the camera RAW limit in
 * container/src/validation.ts). Checked against the object's size before any
 * bytes are read, so an oversized upload never lands in Durable Object memory.
 */
const MAX_INPUT_BYTES = 100 * 1024 * 1024;

/**
 * Uploads held in memory at once, across all pictures being processed. A
 * Durable Object has 128 MB for everything, so large files take turns.
 */
const MAX_BYTES_IN_FLIGHT = 32 * 1024 * 1024;

/** The first container instance. `processImage()` uses this one too. */
const CONTAINER_NAME = 'image-processor';

/**
 * Failures caused by the input itself. Retrying cannot fix them, so the record
 * is marked failed on the first one and the stored upload is deleted. Other
 * failures (timeouts, an unavailable container) are tried again, and keep the
 * upload so `retry()` can run after the last one.
 */
const INPUT_ERROR_CODES = new Set([
	'FILE_TOO_LARGE',
	'DIMENSIONS_TOO_LARGE',
	'UNSUPPORTED_FORMAT',
	'TOO_MANY_FRAMES',
	'CORRUPTED_FILE',
	'SVG_MALICIOUS',
]);

/** Map ImageMetadata to database record fields */
function metadataToRecord(metadata: ImageMetadata): Record<string, unknown> {
	return {
		mime_type: metadata.mime_type ?? null,
		file_size: metadata.file_size ?? null,
		width: metadata.width ?? null,
		height: metadata.height ?? null,
		aspect_ratio: metadata.aspect_ratio ?? null,
		has_transparency: metadata.has_transparency ?? null,
		is_animated: metadata.is_animated ?? null,
		frame_count: metadata.frame_count ?? null,
		background_color: metadata.background_color ?? null,
		accent_color: metadata.accent_color ?? null,
		luminance: metadata.luminance ?? null,
		date_taken: metadata.date_taken ?? null,
		gps:
			metadata.gps_latitude != null && metadata.gps_longitude != null
				? { lat: metadata.gps_latitude, lon: metadata.gps_longitude }
				: null,
	};
}

/**
 * Normalize a prefix string into a pathname-style base_path.
 * Always starts with '/', never ends with '/'.
 * e.g. 'images' → '/images', '/photos/' → '/photos', '' → '/'
 */
function normalizeBasePath(prefix: string): string {
	let p = prefix.startsWith('/') ? prefix : `/${prefix}`;
	if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
	return p;
}

/**
 * Construct an R2 key from a base_path, image ID, and object name.
 * base_path is a pathname like '/images', so we strip the leading '/'.
 * e.g. ('/images', 'abc', 'original') → 'images/abc/original'
 *      ('/', 'abc', 'original') → 'abc/original'
 */
function r2Key(base_path: string, id: string, name: string): string {
	const prefix = base_path === '/' ? '' : base_path.slice(1);
	return prefix ? `${prefix}/${id}/${name}` : `${id}/${name}`;
}

/**
 * Where the unprocessed upload waits for the alarm: a sibling prefix
 * (`images` → `images-raw/{id}`), outside the `{prefix}/{id}/{variant}` tree
 * the CDN handle serves, so an upload is never served as an image before the
 * pipeline has validated and re-encoded it. A nested prefix (`images/avatars`)
 * puts this key under a handle serving a shorter one (`images`); stored as
 * `application/octet-stream`, it is then only ever sent as an attachment.
 */
function rawKey(base_path: string, id: string): string {
	const prefix = base_path === '/' ? '' : base_path.slice(1);
	return `${prefix || 'images'}-raw/${id}`;
}

/** Byte size of upload data when it is known without reading a stream */
function knownSize(
	data: File | Blob | ArrayBuffer | Uint8Array | ReadableStream,
): number | null {
	if (data instanceof Blob) return data.size;
	if (data instanceof ArrayBuffer) return data.byteLength;
	if (ArrayBuffer.isView(data)) return data.byteLength;
	return null;
}

/** The wait before the first retry; each later one waits twice as long as the last */
const RETRY_BASE_DELAY_MS = 10_000;

/**
 * When a picture that has failed `retry_count` times before may be tried
 * again: 10 s after the first failure, then 20 s, 40 s, … so a container that
 * is restarting or being rolled out has time to come back.
 */
function nextAttemptAt(retry_count: number): number {
	return Date.now() + RETRY_BASE_DELAY_MS * 2 ** retry_count;
}

/**
 * SQL for when a row may next be processed: a pending row's
 * `_processing.next_attempt_at`, otherwise 0 (at once).
 */
const DUE_AT_SQL = `CASE WHEN processing_status = 'pending' AND json_valid(_processing) THEN COALESCE(json_extract(_processing, '$.next_attempt_at'), 0) ELSE 0 END`;

/**
 * Pre-fetch watermark images from R2 before calling the container.
 * R2Bucket itself cannot cross DO RPC boundaries, so we read the bytes here
 * (where we have R2 access) and pass the data through.
 */
async function prefetchWatermarkImages(
	bucket: R2Bucket,
	variants?: VariantConfig[],
): Promise<Map<string, ArrayBuffer> | undefined> {
	if (!variants?.length) return undefined;
	const image_paths = new Set<string>();
	for (const v of variants) {
		if (v.watermark?.image) image_paths.add(v.watermark.image);
	}
	if (!image_paths.size) return undefined;
	const result = new Map<string, ArrayBuffer>();
	for (const path of image_paths) {
		if (path.startsWith('http://') || path.startsWith('https://')) {
			const res = await fetch(path);
			if (res.ok) result.set(path, await res.arrayBuffer());
		} else {
			const obj = await bucket.get(path);
			if (obj) result.set(path, await obj.arrayBuffer());
		}
	}
	return result.size ? result : undefined;
}

type ImageRecordWithProcessing = ImageRecord & { _processing?: string };

interface ProcessingData {
	keep_original?: boolean;
	compress_original?: boolean;
	strip_original_metadata?: boolean;
	variants?: VariantConfig[];
	avatar?: boolean;
	retry_count?: number;
	/** Epoch ms before which a failed picture is not tried again */
	next_attempt_at?: number;
}

/** Parse the _processing JSON column, returning defaults on failure */
function parseProcessing(raw: string | undefined | null): ProcessingData {
	if (!raw) return {};
	try {
		return JSON.parse(raw);
	} catch {
		return {};
	}
}

/** Safely get a record by ID, returning null instead of throwing on 404 */
function tryGet(db: AnyDatabaseServer, entityType: string, id: string) {
	try {
		return db.get(entityType, id);
	} catch (err: unknown) {
		if ((err as { status?: number } | null)?.status === 404) return null;
		throw err;
	}
}

/**
 * Factory function that returns helper methods for image processing
 * integrated with @delightstack/database.
 *
 * Usage:
 *   const images = imageProcessing(db, {
 *     container: () => env.IMAGE_PROCESSOR,
 *     bucket: () => env.MEDIA_BUCKET,
 *   });
 *
 *   const record = await images.upload(file, { alt_text: 'Photo' });
 */
export function imageProcessing(db: AnyDatabaseServer, options: ImageProcessingOptions) {
	const prefix = options.prefix ?? 'images';
	const defaultKeepOriginal = options.keep_original ?? true;
	const defaultCompressOriginal = options.compress_original ?? true;
	const defaultStripOriginalMetadata = options.strip_original_metadata ?? true;
	const defaultVariants = options.variants;
	const concurrency = Math.max(1, Math.floor(options.concurrency ?? 3));
	const MAX_RETRIES = 5;

	/**
	 * Pictures this object is uploading or processing right now. A 'pending'
	 * one in here is still being written to R2, and a 'processing' one that
	 * isn't in here was abandoned.
	 */
	const in_flight = new Set<string>();
	let bytes_in_flight = 0;
	let waiting_for_bytes: (() => void)[] = [];

	/** Waits until `size` more bytes fit in memory. A picture on its own always fits. */
	async function reserveBytes(size: number): Promise<void> {
		while (bytes_in_flight > 0 && bytes_in_flight + size > MAX_BYTES_IN_FLIGHT) {
			await new Promise<void>((resolve) => waiting_for_bytes.push(resolve));
		}
		bytes_in_flight += size;
	}

	function releaseBytes(size: number): void {
		bytes_in_flight -= size;
		const waiting = waiting_for_bytes;
		waiting_for_bytes = [];
		for (const resolve of waiting) resolve();
	}

	/**
	 * Marks a pending picture as being processed. False when another alarm took
	 * it first (or it was deleted): there is no `await` between the check and
	 * the update, so only one caller can win.
	 */
	function claim(image_id: string): boolean {
		if (in_flight.has(image_id)) return false;
		if (tryGet(db, 'image', image_id)?.processing_status !== 'pending') return false;
		db.update('image', image_id, { processing_status: 'processing' });
		in_flight.add(image_id);
		return true;
	}

	/**
	 * Arm the alarm for the earliest picture left that this object isn't
	 * already working on: now for one that is due, or when the soonest retry
	 * wait ends. In-flight rows fill at most `in_flight.size` of the rows read,
	 * so the first one not in flight is the earliest.
	 */
	async function armForRemaining(): Promise<void> {
		const rows = db.exec(
			`SELECT id, ${DUE_AT_SQL} AS due_at FROM image WHERE processing_status IN ('pending', 'processing') ORDER BY due_at LIMIT ${in_flight.size + 1}`,
		) as unknown as { id: string; due_at: number }[];
		const next = rows.find((row) => !in_flight.has(row.id));
		// A due row's time is 0; ask for now rather than the epoch
		if (next) await db.armAlarm(Math.max(Number(next.due_at), Date.now()));
	}

	/**
	 * Process one claimed picture on the named container instance and store the
	 * outcome on its record. False when that instance could not be started and
	 * the picture was put back.
	 */
	async function processOne(
		image: ImageRecordWithProcessing,
		instance: string,
	): Promise<boolean> {
		const bucket = options.bucket();
		const container = options.container();
		const proc = parseProcessing(image._processing);
		const raw_key = rawKey(image.base_path, image.id);
		const original_key = r2Key(image.base_path, image.id, 'original');
		// Uploads made before raw uploads moved out of the served tree
		// still wait at the 'original' key; read those from there.
		let source_key = raw_key;
		let reserved_bytes = 0;

		try {
			let head = await bucket.head(raw_key);
			if (!head) {
				source_key = original_key;
				head = await bucket.head(original_key);
			}
			if (!head) {
				// Image was deleted during processing
				db.delete('image', image.id);
				return true;
			}

			if (head.size > MAX_INPUT_BYTES) {
				throw createError('FILE_TOO_LARGE', {
					max_bytes: MAX_INPUT_BYTES,
					actual_bytes: head.size,
				});
			}

			await reserveBytes(head.size);
			reserved_bytes = head.size;

			const object = await bucket.get(source_key);
			if (!object) {
				db.delete('image', image.id);
				return true;
			}
			const input = await object.arrayBuffer();

			// Options left unset on avatar uploads stay unset so the
			// container applies its avatar preset (no original kept).
			const variants_config =
				proc.variants ?? (proc.avatar ? undefined : defaultVariants);
			const keep_original =
				proc.keep_original ?? (proc.avatar ? undefined : defaultKeepOriginal);
			const compress_original =
				proc.compress_original ?? (proc.avatar ? undefined : defaultCompressOriginal);
			const keeps_original = keep_original ?? false;

			// Call Container DO via RPC. We pre-fetch watermark images here
			// (where we have R2 access) because R2Bucket itself cannot be
			// serialized across DO RPC boundaries.
			const watermark_images = await prefetchWatermarkImages(bucket, variants_config);
			const stub = container.getByName(instance) as unknown as ImageProcessorContainer;
			const result = await stub.process(input, {
				variants: variants_config,
				compress_original,
				// Without this the container falls back to its own default
				// (true) and fabricates a compressed 'original' variant the
				// caller asked to discard.
				keep_original,
				strip_original_metadata:
					proc.strip_original_metadata ?? defaultStripOriginalMetadata,
				avatar: proc.avatar,
				watermark_images,
			} as unknown as Parameters<ImageProcessorContainer['process']>[1]);

			// Write variants to R2 (parallel)
			const outputVariants: OutputVariant[] = await Promise.all(
				result.variants.map(async (variant) => {
					const key = r2Key(image.base_path, image.id, variant.name);
					const customMetadata: Record<string, string> = {
						width: String(variant.width),
						height: String(variant.height),
					};
					if (variant.name === 'original' && image.file_name) {
						customMetadata['original-filename'] = image.file_name;
					}
					await bucket.put(key, variant.data, {
						httpMetadata: {
							contentType: variant.mime_type,
							cacheControl: 'public, max-age=31536000, immutable',
						},
						customMetadata,
					});
					return {
						name: variant.name,
						key,
						mime_type: variant.mime_type,
						width: variant.width,
						height: variant.height,
						file_size: variant.file_size,
						is_animated: variant.is_animated,
						fit: variant.fit,
						watermarked: variant.watermarked || undefined,
					};
				}),
			);
			const written_keys = outputVariants.map((v) => v.key);

			// The pipeline emits no 'original' when the original is kept
			// uncompressed: store the upload itself there, typed by the
			// format the pipeline detected from its bytes rather than the
			// type the client claimed. An SVG's sanitized output IS its
			// 'original' variant, so it never takes this path.
			const has_original_variant = outputVariants.some(
				(variant) => variant.name === 'original',
			);
			// Cleared only once the record is updated: a retry after a
			// failed update must still find its source.
			const delete_legacy_original = !keeps_original && !has_original_variant;
			if (keeps_original && !has_original_variant) {
				const customMetadata: Record<string, string> = {
					width: String(result.metadata.width),
					height: String(result.metadata.height),
				};
				if (image.file_name) {
					customMetadata['original-filename'] = image.file_name;
				}
				await bucket.put(original_key, input, {
					httpMetadata: {
						contentType: result.metadata.mime_type,
						cacheControl: 'public, max-age=31536000, immutable',
					},
					customMetadata,
				});
				written_keys.push(original_key);
			}

			// Check if image was deleted during processing
			const stillExists = tryGet(db, 'image', image.id);
			if (!stillExists) {
				// Clean up R2 objects that were just written, and the source
				await Promise.all(written_keys.map((k) => bucket.delete(k)));
				await bucket.delete(source_key);
				return true;
			}

			// Update record to 'processed' with metadata
			const fields = metadataToRecord(result.metadata);
			db.update('image', image.id, {
				processing_status: 'processed',
				error_code: null,
				...fields,
				thumbhash: result.thumbhash,
				variants: outputVariants,
				_processing: null,
			});

			// The source has been consumed: the raw upload goes, and a
			// legacy upload at the 'original' key either was overwritten
			// above or goes here. A failed delete leaves an orphaned
			// object rather than failing an image that is processed.
			if (source_key === raw_key) {
				await bucket.delete(raw_key).catch(() => {});
			}
			if (delete_legacy_original) {
				await bucket.delete(original_key).catch(() => {});
			}
		} catch (error: unknown) {
			// Narrow caller errors to the image error-code enum — stray error
			// codes (e.g. DelightError.unauthorized → 'unauthorized') would
			// fail enum validation when persisted on the record.
			const IMAGE_ERROR_CODES = new Set([
				'FILE_NOT_FOUND',
				'FILE_TOO_LARGE',
				'DIMENSIONS_TOO_LARGE',
				'UNSUPPORTED_FORMAT',
				'TOO_MANY_FRAMES',
				'CORRUPTED_FILE',
				'SVG_MALICIOUS',
				'PROCESSING_TIMEOUT',
				'CONTAINER_UNAVAILABLE',
				'INTERNAL_ERROR',
			]);
			const raw_code = (error as { code?: string })?.code;
			const code =
				raw_code && IMAGE_ERROR_CODES.has(raw_code) ? raw_code : 'INTERNAL_ERROR';
			if (code === 'INTERNAL_ERROR') console.error('[@delightstack/images]', error);

			// Deleted while it was being processed: only its upload is left to clear
			if (!tryGet(db, 'image', image.id)) {
				await bucket.delete(source_key).catch(() => {});
				return true;
			}

			// The app may allow fewer container instances than `concurrency`. An
			// extra instance that can't start says nothing about the picture, so
			// the picture goes back unharmed for an instance that does run.
			if (code === 'CONTAINER_UNAVAILABLE' && instance !== CONTAINER_NAME) {
				db.update('image', image.id, { processing_status: 'pending' });
				return false;
			}

			const retries = (proc.retry_count ?? 0) + 1;
			// A file that can't be processed now can't be processed later either
			const failed = retries >= MAX_RETRIES || INPUT_ERROR_CODES.has(code);
			db.update('image', image.id, {
				processing_status: failed ? 'failed' : 'pending',
				error_code: code,
				_processing: JSON.stringify({
					...proc,
					retry_count: retries,
					next_attempt_at: failed ? undefined : nextAttemptAt(proc.retry_count ?? 0),
				}),
			});
			if (INPUT_ERROR_CODES.has(code)) {
				await bucket.delete(source_key).catch(() => {});
			}
		} finally {
			releaseBytes(reserved_bytes);
		}
		return true;
	}

	const integration = {
		/**
		 * Upload an image for processing.
		 * Creates a pending record and schedules processing via DO alarm.
		 * Returns immediately — processing happens asynchronously.
		 */
		async upload(
			data: File | Blob | ArrayBuffer | Uint8Array | ReadableStream,
			uploadOptions?: UploadOptions,
		): Promise<ImageRecord> {
			if (uploadOptions?.data) {
				for (const key of Object.keys(uploadOptions.data)) {
					if (RESERVED_IMAGE_FIELDS.has(key as never)) {
						throw DelightError.badRequest(
							`'${key}' is managed by the image processor and cannot be set in upload data`,
							{
								code: 'RESERVED_FIELD',
								detail: JSON.stringify({ field: key }),
							},
						);
					}
				}
			}

			const size = knownSize(data);
			if (size !== null && size > MAX_INPUT_BYTES) {
				throw createError('FILE_TOO_LARGE', {
					max_bytes: MAX_INPUT_BYTES,
					actual_bytes: size,
				});
			}

			// Extract file_name from File object if available
			const file_name =
				uploadOptions?.file_name ?? (data instanceof File ? data.name : null);

			// Store processing options for processAlarm. Avatar uploads leave
			// unset options unset so the container's avatar preset applies —
			// the factory defaults would otherwise always win over it.
			const avatar = uploadOptions?.avatar === true;
			const processing: ProcessingData = {
				keep_original:
					uploadOptions?.keep_original ?? (avatar ? undefined : defaultKeepOriginal),
				compress_original:
					uploadOptions?.compress_original ??
					(avatar ? undefined : defaultCompressOriginal),
				strip_original_metadata:
					uploadOptions?.strip_original_metadata ?? defaultStripOriginalMetadata,
				variants: uploadOptions?.variants ?? (avatar ? undefined : defaultVariants),
				avatar: uploadOptions?.avatar,
			};

			// base_path is the prefix in pathname format (e.g. '/images')
			// It does NOT include the image ID — that's combined at R2 key construction time
			const basePath = normalizeBasePath(uploadOptions?.prefix ?? prefix);

			// Create pending image record (ID is auto-generated by DatabaseServer)
			const created = db.create('image', {
				base_path: basePath,
				file_name: file_name ?? null,
				alt_text: uploadOptions?.alt_text ?? null,
				processing_status: 'pending',
				error_code: null,
				mime_type: null,
				file_size: null,
				width: null,
				height: null,
				aspect_ratio: null,
				has_transparency: null,
				is_animated: null,
				frame_count: null,
				background_color: null,
				accent_color: null,
				luminance: null,
				date_taken: null,
				gps: null,
				thumbhash: null,
				variants: null,
				_processing: JSON.stringify(processing),
				...uploadOptions?.data,
			}) as unknown as ImageRecord;

			// An alarm that runs before the file is in R2 leaves this record alone
			in_flight.add(created.id);
			try {
				// Write the raw upload outside the served tree. The client-supplied
				// type is not trusted for anything: the pipeline detects the format
				// from the bytes.
				const bucket = options.bucket();
				const raw_key = rawKey(basePath, created.id);
				const customMetadata: Record<string, string> = {};
				if (file_name) {
					customMetadata['original-filename'] = file_name;
				}

				const stored = await bucket.put(raw_key, data, {
					httpMetadata: { contentType: 'application/octet-stream' },
					customMetadata,
				});

				// A stream's size is only known once R2 has it
				if (stored && stored.size > MAX_INPUT_BYTES) {
					await bucket.delete(raw_key);
					db.delete('image', created.id);
					throw createError('FILE_TOO_LARGE', {
						max_bytes: MAX_INPUT_BYTES,
						actual_bytes: stored.size,
					});
				}

				await db.armAlarm(Date.now());

				return created;
			} finally {
				in_flight.delete(created.id);
			}
		},

		/**
		 * Process pending images, up to `concurrency` at once. Called from the
		 * DO's alarm handler.
		 */
		async processAlarm(): Promise<void> {
			// Only pick up 'pending' records to avoid racing with another alarm,
			// and only those whose retry wait is over. Stuck 'processing'
			// records are handled by the retry query below.
			const pending = (
				db.exec(
					`SELECT * FROM image WHERE processing_status = 'pending' AND ${DUE_AT_SQL} <= ? LIMIT ${in_flight.size + 10}`,
					Date.now(),
				) as unknown as ImageRecordWithProcessing[]
			).filter((image) => !in_flight.has(image.id));

			if (!pending.length) {
				// Check for stuck 'processing' records and reset them to pending (with retry count)
				const stuck = (
					db.exec(
						`SELECT * FROM image WHERE processing_status = 'processing' LIMIT ${in_flight.size + 5}`,
					) as unknown as ImageRecordWithProcessing[]
				).filter((image) => !in_flight.has(image.id));
				if (stuck.length) {
					for (const image of stuck) {
						const proc = parseProcessing(image._processing);
						const retries = (proc.retry_count ?? 0) + 1;
						if (retries > MAX_RETRIES) {
							db.update('image', image.id, {
								processing_status: 'failed',
								error_code: 'INTERNAL_ERROR',
							});
						} else {
							db.update('image', image.id, {
								processing_status: 'pending',
								_processing: JSON.stringify({
									...proc,
									retry_count: retries,
									next_attempt_at: nextAttemptAt(proc.retry_count ?? 0),
								}),
							});
						}
					}
				}
				await armForRemaining();
				return;
			}

			// Each lane works on one picture at a time on its own container instance.
			// The names are fixed, so every database of an app shares the same few
			// instances and together they never start more than `concurrency`.
			const lanes = Array.from({ length: concurrency }, async (_, lane) => {
				const instance = lane === 0 ? CONTAINER_NAME : `${CONTAINER_NAME}-${lane + 1}`;
				for (let image = pending.shift(); image; image = pending.shift()) {
					if (!claim(image.id)) continue;
					try {
						if (!(await processOne(image, instance))) return;
					} finally {
						in_flight.delete(image.id);
					}
				}
			});
			// Every lane finishes before a failure (of the database, not of a
			// picture) is reported, so the alarm never ends with work under way
			const outcomes = await Promise.allSettled(lanes);

			// Go again while anything is left: more pictures than one alarm takes,
			// ones an earlier alarm was cut off from, or failed ones waiting out
			// their retry delay
			await armForRemaining();

			const failure = outcomes.find((outcome) => outcome.status === 'rejected');
			if (failure) throw failure.reason;
		},

		/**
		 * Delete an image and all its R2 objects.
		 */
		async delete(image_id: string): Promise<void> {
			const image = tryGet(db, 'image', image_id) as ImageRecord | null;
			if (!image) return;

			const bucket = options.bucket();

			// Delete all R2 objects under the image's path
			const rawVariants = image.variants;
			const variants = (
				typeof rawVariants === 'string' ? JSON.parse(rawVariants) : (rawVariants ?? [])
			) as { name: string }[];
			const keys = variants.map((v) => r2Key(image.base_path, image.id, v.name));
			keys.push(r2Key(image.base_path, image.id, 'original'));
			keys.push(rawKey(image.base_path, image.id));

			await Promise.all(keys.map((k) => bucket.delete(k)));

			// Delete the database record
			db.delete('image', image_id);
		},

		/**
		 * Retry a failed image — reset to pending with a fresh retry budget
		 * and schedule the alarm. Throws FILE_NOT_FOUND when the upload is no
		 * longer stored (it is deleted once processing succeeds, and when it
		 * fails because of the file itself).
		 */
		async retry(image_id: string): Promise<void> {
			const image = tryGet(db, 'image', image_id) as
				| (ImageRecord & { _processing?: string | null })
				| null;
			if (!image) throw createError('FILE_NOT_FOUND', { image_id });

			const bucket = options.bucket();
			let source = await bucket.head(rawKey(image.base_path, image.id));
			// A processed record's 'original' key holds pipeline output, not
			// an upload; only unprocessed records may still have a legacy
			// upload waiting there.
			if (!source && image.processing_status !== 'processed') {
				source = await bucket.head(r2Key(image.base_path, image.id, 'original'));
			}
			if (!source) throw createError('FILE_NOT_FOUND', { image_id });

			const proc = parseProcessing(image._processing);
			db.update('image', image_id, {
				processing_status: 'pending',
				error_code: null,
				_processing: JSON.stringify({
					...proc,
					retry_count: 0,
					next_attempt_at: undefined,
				}),
			});
			await db.armAlarm(Date.now());
		},

		/**
		 * Get the current status of an image.
		 */
		getStatus(image_id: string): ImageRecord | null {
			return tryGet(db, 'image', image_id) as ImageRecord | null;
		},
	};

	// Self-register with the DO's alarm registry so the subclass doesn't have
	// to hand-write an alarm() fan-out (the optional call tolerates mock DBs).
	db.registerAlarm?.('images', () => integration.processAlarm());

	return integration;
}
