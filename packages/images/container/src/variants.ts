import sharp from 'sharp';
import { formatHex, parse } from 'culori';
import type { MetadataResult } from './metadata';
import { applyWatermarkToVariant } from './watermark';

/** Watermark configuration for a variant */
export interface WatermarkConfig {
	text?: string;
	image?: string;
	layout?: 'repeat' | 'center' | 'corner';
	opacity?: number;
	rotation?: number;
	gap?: number;
	position?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
	scale?: number;
}

export interface VariantConfig {
	name: string;
	max_dimension: number;
	format: 'avif' | 'webp' | 'jpeg' | 'png';
	quality?: number;
	effort?: number;
	fit?: 'inside' | 'cover';
	/** CSS color behind the see-through parts of a JPEG. Default: white */
	background?: string;
	watermark?: WatermarkConfig;
}

export interface GeneratedVariant {
	name: string;
	data: Buffer;
	width: number;
	height: number;
	mime_type: string;
	file_size: number;
	is_animated: boolean;
	fit?: 'inside' | 'cover';
	watermarked: boolean;
}

/** Default variants when none are specified */
export const DEFAULT_VARIANT_CONFIGS: VariantConfig[] = [
	{
		name: 'default',
		max_dimension: 2048,
		format: 'avif',
		quality: 50,
		effort: 4,
		fit: 'inside',
	},
	{
		name: 'thumbnail',
		max_dimension: 640,
		format: 'avif',
		quality: 50,
		effort: 4,
		fit: 'cover',
	},
];

/** Resolve default fit per variant config if not explicitly set */
export function resolveConfigs(configs: VariantConfig[] | undefined): VariantConfig[] {
	const resolved = configs?.length
		? configs.map((c) => ({ ...c }))
		: DEFAULT_VARIANT_CONFIGS.map((c) => ({ ...c }));

	for (const config of resolved) {
		if (!config.fit) {
			config.fit = config.max_dimension > 1024 ? 'inside' : 'cover';
		}
	}

	return resolved;
}

export const FORMAT_MIME: Record<string, string> = {
	avif: 'image/avif',
	webp: 'image/webp',
	jpeg: 'image/jpeg',
	png: 'image/png',
};

const DEFAULT_QUALITY: Record<string, number> = {
	avif: 50,
	webp: 75,
	jpeg: 80,
};

/** A CSS color as the hex sharp understands (it reads no oklch() itself) */
function backgroundHex(config: VariantConfig): string {
	const hex = formatHex(parse(config.background ?? '#ffffff'));
	if (!hex) {
		throw new Error(
			`Variant '${config.name}': '${config.background}' is not a CSS color for 'background'`,
		);
	}
	return hex;
}

/** Resize a still picture, put its watermark on, and encode it in the format asked for */
async function renderVariant(
	input: Buffer,
	metadata: Pick<MetadataResult, 'width' | 'height' | 'has_transparency'>,
	config: VariantConfig,
	watermark_images?: Map<string, ArrayBuffer>,
): Promise<GeneratedVariant> {
	const max_dimension = config.max_dimension;
	const fit = config.fit ?? (max_dimension > 1024 ? 'inside' : 'cover');

	const resize = sharp(input).rotate();
	if (Math.max(metadata.width, metadata.height) >= max_dimension) {
		resize.resize(max_dimension, max_dimension, {
			fit: fit === 'inside' ? 'inside' : 'outside',
			withoutEnlargement: true,
		});
	}
	// PNG in between because it loses nothing
	const resized = await resize.png().toBuffer({ resolveWithObject: true });

	const watermark = config.name === 'original' ? undefined : config.watermark;
	const picture = watermark
		? await applyWatermarkToVariant(
				resized.data,
				{ width: resized.info.width, height: resized.info.height },
				watermark,
				watermark_images,
			)
		: resized.data;

	let pipeline = sharp(picture);
	const quality = config.quality ?? DEFAULT_QUALITY[config.format];
	switch (config.format) {
		case 'avif':
			pipeline = pipeline.avif({ quality, effort: config.effort ?? 4 });
			break;
		case 'webp':
			pipeline = pipeline.webp({ quality });
			break;
		case 'jpeg':
			// JPEG has no transparency: without a background it would turn black
			if (metadata.has_transparency) {
				pipeline = pipeline.flatten({ background: backgroundHex(config) });
			}
			pipeline = pipeline.jpeg({ quality, mozjpeg: true });
			break;
		case 'png':
			pipeline = pipeline.png({ compressionLevel: 9 });
			break;
	}

	const result = await pipeline.toBuffer({ resolveWithObject: true });

	return {
		name: config.name,
		data: result.data,
		width: result.info.width,
		height: result.info.height,
		mime_type: FORMAT_MIME[config.format],
		file_size: result.data.byteLength,
		is_animated: false,
		fit,
		watermarked: !!watermark,
	};
}

/** Every variant asked for, from one still picture. `input` is never enlarged. */
export async function renderVariants(
	input: Buffer,
	metadata: Pick<MetadataResult, 'width' | 'height' | 'has_transparency'>,
	configs: VariantConfig[],
	watermark_images?: Map<string, ArrayBuffer>,
): Promise<GeneratedVariant[]> {
	const variants: GeneratedVariant[] = [];
	for (const config of configs) {
		variants.push(await renderVariant(input, metadata, config, watermark_images));
	}
	return variants;
}

/**
 * Re-encode the original at full resolution. `rotate()` bakes in the EXIF
 * orientation; with `strip_metadata` only the ICC profile is carried over
 * (EXIF, GPS and XMP are dropped), otherwise all metadata is kept.
 */
export async function generateCompressedOriginal(
	input: Buffer,
	is_animated: boolean,
	strip_metadata = true,
): Promise<GeneratedVariant> {
	const format = is_animated ? 'webp' : 'avif';
	const sharpOpts = is_animated ? { animated: true } : {};

	let pipeline = sharp(input, sharpOpts).rotate();
	pipeline = strip_metadata ? pipeline.keepIccProfile() : pipeline.keepMetadata();

	if (format === 'avif') {
		pipeline = pipeline.avif({ quality: 50, effort: 4 });
	} else {
		pipeline = pipeline.webp({ quality: 75 });
	}

	const result = await pipeline.toBuffer({ resolveWithObject: true });

	let height = result.info.height;
	if (is_animated) {
		const meta = await sharp(result.data).metadata();
		if (meta.pageHeight) height = meta.pageHeight;
	}

	return {
		name: 'original',
		data: result.data,
		width: result.info.width,
		height,
		mime_type: FORMAT_MIME[format],
		file_size: result.data.byteLength,
		is_animated,
		watermarked: false,
	};
}
