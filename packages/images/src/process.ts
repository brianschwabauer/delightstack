import type {
	ProcessImageOptions,
	ProcessImageResult,
	OutputVariant,
	VariantConfig,
} from './types.js';
import type { ImageProcessorContainer } from './container.js';
import { createError } from './errors.js';
import { generateTimestampID } from '@delightstack/utilities';

/** The largest input any format may be (the camera RAW limit in container/src/validation.ts) */
const MAX_INPUT_BYTES = 100 * 1024 * 1024;

/**
 * Pre-fetch watermark images from R2 (or HTTP) before calling the container.
 * R2Bucket itself cannot cross DO RPC boundaries, so we read the bytes here
 * (where we have R2 access) and pass them through the `watermark_images`
 * option instead. Mirrors the Mode 1 (integration.ts) approach.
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

/**
 * Process an image synchronously (Mode 2: standalone, without database integration).
 *
 * Reads from R2, sends bytes to the Container DO via RPC,
 * writes variants back to R2, and returns the result.
 */
export async function processImage(
	binding: DurableObjectNamespace<ImageProcessorContainer>,
	options: ProcessImageOptions,
): Promise<ProcessImageResult> {
	// 1. Read input from R2, refusing anything over the largest format limit
	//    before its body is read into memory
	const object = await options.bucket.get(options.key);
	if (!object) {
		throw createError('FILE_NOT_FOUND', { key: options.key });
	}
	if (object.size > MAX_INPUT_BYTES) {
		await object.body.cancel().catch(() => {});
		throw createError('FILE_TOO_LARGE', {
			max_bytes: MAX_INPUT_BYTES,
			actual_bytes: object.size,
		});
	}

	// 2. Call Container DO via RPC. Pre-fetch watermark images here because
	//    R2Bucket itself can't be serialized across the DO RPC boundary —
	//    passing the bucket directly fails with DataCloneError. Mirrors the
	//    Mode 1 (integration.ts) pattern.
	const watermark_images = await prefetchWatermarkImages(
		options.bucket,
		options.variants,
	);
	const stub = binding.getByName('image-processor') as unknown as ImageProcessorContainer;
	const result = await stub.process(await object.arrayBuffer(), {
		variants: options.variants,
		compress_original: options.compress_original ?? true,
		// Mirrors Mode 1: without this the container defaults keep_original to
		// true and emits a metadata-carrying (EXIF/GPS) compressed 'original'
		// the caller asked to discard.
		keep_original: options.keep_original,
		strip_original_metadata: options.strip_original_metadata,
		avatar: options.avatar,
		watermark_images,
	} as unknown as Parameters<ImageProcessorContainer['process']>[1]);

	// 3. Each file gets a folder of its own, named after it: 'uploads/a.jpg'
	//    writes 'uploads/a/default', so two files in one folder never overwrite
	//    each other's variants. A leading dot names a file, not an extension.
	const basePath = options.key.replace(/(?<=[^/])\.[^./]+$/, '');

	// 4. Write variants to R2 (parallel)
	const outputVariants: OutputVariant[] = await Promise.all(
		result.variants.map(async (variant) => {
			const key = `${basePath}/${variant.name}`;

			const customMetadata: Record<string, string> = {
				width: String(variant.width),
				height: String(variant.height),
			};

			const httpMetadata: R2HTTPMetadata = {
				contentType: variant.mime_type,
				cacheControl: 'public, max-age=31536000, immutable',
			};

			if (variant.name === 'original' && result.metadata.file_name) {
				customMetadata['original-filename'] = result.metadata.file_name;
			}

			await options.bucket.put(key, variant.data, {
				httpMetadata,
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

	// 5. If keep_original is explicitly false, delete the upload, unless this
	//    call just wrote a variant to that same key
	if (
		options.keep_original === false &&
		!outputVariants.some((variant) => variant.key === options.key)
	) {
		await options.bucket.delete(options.key);
	}

	// 6. Return result without binary data
	return {
		ok: true,
		job_id: generateTimestampID(),
		metadata: result.metadata,
		thumbhash: result.thumbhash,
		variants: outputVariants,
	};
}
