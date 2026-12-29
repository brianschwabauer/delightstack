import sharp from 'sharp';
import { detectMimeType } from './mime';
import { createValidationError, decodeError, validateInput } from './validation';
import { extractMetadata, type MetadataResult } from './metadata';
import { extractColors, type ColorResult } from './colors';
import {
	renderVariants,
	generateCompressedOriginal,
	resolveConfigs,
	type VariantConfig,
	type GeneratedVariant,
} from './variants';
import { generateThumbHash } from './thumbhash';
import { svgPipeline } from './svg';
import { pdfPipeline } from './pdf';
import { faceCrop, AVATAR_DEFAULTS } from './face-crop';
import { applyWatermarkToVariant } from './watermark';

export interface ProcessOptions {
	variants?: VariantConfig[];
	compress_original?: boolean;
	keep_original?: boolean;
	/** Drop EXIF/GPS/XMP from the compressed original (ICC profile kept). Default: true */
	strip_original_metadata?: boolean;
	avatar?: boolean;
	watermark_images?: Map<string, ArrayBuffer>;
	file_name?: string;
}

export interface PipelineResult {
	metadata: MetadataResult & ColorResult;
	thumbhash: string;
	variants: GeneratedVariant[];
}

/**
 * Main processing pipeline entry point.
 * Called by the HTTP server with raw image bytes and options.
 */
export async function process(
	data: ArrayBuffer,
	options: ProcessOptions,
): Promise<PipelineResult> {
	// 1. Detect MIME type
	const mimeResult = await detectMimeType(data);
	if (!mimeResult) {
		throw Object.assign(new Error('Could not detect file type'), {
			code: 'UNSUPPORTED_FORMAT',
			details: { mime_type: 'unknown', file_extension: 'unknown' },
		});
	}

	// 2. Validate input
	validateInput(data, mimeResult);

	// 3. Route by format
	if (mimeResult.mime_type === 'image/svg+xml') {
		return svgPipeline(data, options);
	}
	if (mimeResult.mime_type === 'application/pdf') {
		return pdfPipeline(data, options);
	}

	// 4. Standard image pipeline
	return imagePipeline(data, mimeResult, options);
}

/**
 * Generate variants for animated images. WebP keeps every frame; a variant in
 * any other format is a still of `first_frame`.
 */
async function generateAnimatedVariants(
	input: Buffer,
	first_frame: Buffer,
	metadata: MetadataResult,
	configs: VariantConfig[],
	options: {
		compress_original: boolean;
		keep_original: boolean;
		strip_original_metadata: boolean;
		watermark_images?: Map<string, ArrayBuffer>;
	},
): Promise<GeneratedVariant[]> {
	const longEdge = Math.max(metadata.width, metadata.height);
	const results: GeneratedVariant[] = [];

	for (const config of configs) {
		if (config.format !== 'webp') {
			results.push(
				...(await renderVariants(
					first_frame,
					metadata,
					[config],
					options.watermark_images,
				)),
			);
			continue;
		}

		const fit = config.fit ?? (config.max_dimension > 1024 ? 'inside' : 'cover');
		const sharpFit: 'inside' | 'outside' = fit === 'inside' ? 'inside' : 'outside';
		const maxDim = config.max_dimension;
		const quality = config.quality ?? 75; // WebP default for animated
		const needsResize = longEdge >= maxDim;

		// Resize animated (preserving all frames), or just re-encode at original size
		const pipeline = sharp(input, { animated: true });
		if (needsResize) {
			pipeline.resize(maxDim, maxDim, { fit: sharpFit, withoutEnlargement: true });
		}
		const resized = await pipeline.toBuffer({ resolveWithObject: true });

		const outMeta = await sharp(resized.data, { animated: true }).metadata();
		const height = outMeta.pageHeight ?? resized.info.height;
		const hasWatermark = config.watermark && config.name !== 'original';

		let finalData: Buffer;
		if (hasWatermark) {
			// For animated watermarks: extract first frame, watermark it,
			// then composite the watermarked first frame back onto the animation
			const firstFrame = await sharp(resized.data, { page: 0 }).png().toBuffer();
			const watermarkedFrame = await applyWatermarkToVariant(
				firstFrame,
				{ width: resized.info.width, height },
				config.watermark!,
				options.watermark_images,
			);
			// Re-encode with watermarked first frame composited
			finalData = await sharp(resized.data, { animated: true })
				.composite([
					{ input: watermarkedFrame, tile: false, blend: 'over', gravity: 'northwest' },
				])
				.webp({ quality })
				.toBuffer();
		} else {
			finalData = await sharp(resized.data, { animated: true })
				.webp({ quality })
				.toBuffer();
		}

		results.push({
			name: config.name,
			data: finalData,
			width: resized.info.width,
			height,
			mime_type: 'image/webp',
			file_size: finalData.byteLength,
			is_animated: true,
			fit,
			watermarked: !!hasWatermark,
		});
	}

	// Compressed original for animated: always WebP
	if (options.compress_original && options.keep_original) {
		const source = sharp(input, { animated: true });
		const compressed = await (
			options.strip_original_metadata ? source.keepIccProfile() : source.keepMetadata()
		)
			.webp({ quality: 75 })
			.toBuffer({ resolveWithObject: true });

		const outMeta = await sharp(compressed.data, { animated: true }).metadata();
		const height = outMeta.pageHeight ?? compressed.info.height;

		results.push({
			name: 'original',
			data: compressed.data,
			width: compressed.info.width,
			height,
			mime_type: 'image/webp',
			file_size: compressed.data.byteLength,
			is_animated: true,
			watermarked: false,
		});
	}

	return results;
}

async function imagePipeline(
	data: ArrayBuffer,
	mimeResult: { mime_type: string; extension: string },
	options: ProcessOptions,
): Promise<PipelineResult> {
	const inputBuffer = Buffer.from(data);

	// Decode and check for animation (also detects corrupt files)
	const sharpMeta = await sharp(inputBuffer)
		.metadata()
		.catch((error: unknown) => {
			throw decodeError(error, mimeResult.mime_type);
		});
	// iPhone photos: the bundled sharp reads their header but has no HEVC decoder
	if (sharpMeta.compression === 'hevc') {
		throw createValidationError('UNSUPPORTED_FORMAT', {
			mime_type: mimeResult.mime_type,
			compression: 'hevc',
		});
	}
	const pages = sharpMeta.pages ?? 1;
	const is_animated = pages > 1;

	// Enforce frame limit for animated images
	if (is_animated && pages > 500) {
		throw Object.assign(new Error('Too many animation frames'), {
			code: 'TOO_MANY_FRAMES',
			details: { max_frames: 500, actual_frames: pages },
		});
	}

	// Colors and stills come from the first frame, as PNG because it loses nothing.
	// A still is turned upright here, once: sharp applies EXIF orientation only
	// when asked and drops the tag from what it writes, so colors, thumbhash,
	// avatar crop and variants all read this one buffer. keepMetadata() carries
	// EXIF and the ICC profile on, so the compressed original strips them or
	// keeps them exactly as it does for any other picture.
	const first_frame = is_animated
		? await sharp(inputBuffer, { page: 0 })
				.png()
				.toBuffer()
				.catch((error: unknown) => {
					throw decodeError(error, mimeResult.mime_type);
				})
		: (sharpMeta.orientation ?? 1) === 1
			? inputBuffer
			: await sharp(inputBuffer)
					.rotate()
					.keepMetadata()
					.png()
					.toBuffer()
					.catch((error: unknown) => {
						throw decodeError(error, mimeResult.mime_type);
					});

	// Extract metadata, from a single frame in its own format
	const coreMetadata = await extractMetadata(
		is_animated ? await sharp(inputBuffer, { page: 0 }).toBuffer() : inputBuffer,
		mimeResult,
		data.byteLength,
		options.file_name ?? null,
	);

	// If animated, override the animation fields from the original
	if (is_animated) {
		coreMetadata.is_animated = true;
		coreMetadata.frame_count = pages;
		if (sharpMeta.pageHeight) {
			coreMetadata.height = sharpMeta.pageHeight;
		}
	}

	// Run colors and avatar crop in parallel
	let workingBuffer = first_frame;
	const [colors] = await Promise.all([
		// The first full read of a still picture, so a file that is cut off or
		// damaged past its header fails here
		extractColors(first_frame).catch((error: unknown) => {
			throw decodeError(error, mimeResult.mime_type);
		}),
		(async () => {
			if (options.avatar) {
				workingBuffer = await faceCrop(first_frame, coreMetadata);
			}
		})(),
	]);

	// Apply avatar defaults if avatar mode is active
	const avatarActive = options.avatar === true;
	const effectiveVariants =
		options.variants ?? (avatarActive ? AVATAR_DEFAULTS.variants : undefined);
	const keep_original =
		options.keep_original ?? (avatarActive ? AVATAR_DEFAULTS.keep_original : true);
	const compress_original =
		options.compress_original ??
		(avatarActive ? AVATAR_DEFAULTS.compress_original : true);
	const strip_original_metadata = options.strip_original_metadata ?? true;

	// Resolve variant configs
	const resolvedConfigs = resolveConfigs(effectiveVariants);

	// The defaults are AVIF, which can't hold an animation here (libvips writes
	// none). Nobody asked for that format, so the animation wins: WebP instead.
	if (is_animated && !options.variants?.length) {
		for (const config of resolvedConfigs) {
			config.format = 'webp';
			config.quality = 75; // looks like AVIF's 50
		}
	}

	if (is_animated) {
		const [variants, thumbhash] = await Promise.all([
			generateAnimatedVariants(
				inputBuffer,
				workingBuffer,
				coreMetadata,
				resolvedConfigs,
				{
					compress_original,
					keep_original,
					strip_original_metadata,
					watermark_images: options.watermark_images,
				},
			),
			generateThumbHash(workingBuffer),
		]);

		return {
			metadata: { ...coreMetadata, ...colors },
			thumbhash,
			variants,
		};
	}

	// Static pipeline: resize → watermark → encode
	const [variants, thumbhash] = await Promise.all([
		renderVariants(
			workingBuffer,
			coreMetadata,
			resolvedConfigs,
			options.watermark_images,
		),
		generateThumbHash(workingBuffer),
	]);

	// Compressed original
	if (compress_original && keep_original) {
		variants.push(
			await generateCompressedOriginal(workingBuffer, false, strip_original_metadata),
		);
	}

	return {
		metadata: { ...coreMetadata, ...colors },
		thumbhash,
		variants,
	};
}
