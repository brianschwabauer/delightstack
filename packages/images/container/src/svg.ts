import sharp from 'sharp';
import { generateThumbHash } from './thumbhash';
import { extractColors } from './colors';
import { AVATAR_DEFAULTS, faceCrop } from './face-crop';
import { renderVariants, resolveConfigs, type VariantConfig } from './variants';
import { decodeError } from './validation';
import type { ProcessOptions, PipelineResult } from './pipeline';
import { sanitizeSvg } from './svg-sanitize';

/** The long edge a drawing may reach when only its short edge has a limit ('cover') */
const MAX_LONG_EDGE = 4096;

/**
 * Draw the SVG once, large enough for the largest variant. A drawing has no size
 * of its own to stay under, so a small one is drawn at the size asked for
 * instead of being left small.
 */
async function rasterize(svg: Buffer, configs: VariantConfig[]) {
	// The size sharp gives the SVG, in whole pixels. Measured again enlarged, or an
	// icon 10.6 wide would count as 11. Nothing is drawn, so there is no pixel limit.
	const measure = (zoom: number) =>
		sharp(svg, { limitInputPixels: false, density: 72 * zoom }).metadata();
	let size = await measure(1);
	const zoom = Math.min(
		1000,
		Math.max(1, Math.floor(20_000 / Math.max(size.width ?? 1, size.height ?? 1))),
	);
	if (zoom > 1) size = await measure(zoom);
	const long_edge = Math.max(size.width ?? 1, size.height ?? 1) / zoom;
	const short_edge = Math.min(size.width ?? 1, size.height ?? 1) / zoom;
	const limit = Math.max(MAX_LONG_EDGE, ...configs.map((c) => c.max_dimension));
	const wanted = Math.max(
		// Enough for the colors and the ThumbHash when no variant is drawn
		256,
		...configs.map((c) =>
			c.fit === 'cover' ? (c.max_dimension * long_edge) / short_edge : c.max_dimension,
		),
	);
	const scale = Math.min(wanted, limit) / long_edge;
	return sharp(svg, { density: Math.min(100_000, Math.max(1, 72 * scale)) })
		.png()
		.toBuffer({ resolveWithObject: true });
}

/** Extract dimensions from SVG viewBox or width/height attributes */
function extractSvgDimensions(svgString: string): { width: number; height: number } {
	// Try viewBox first (supports both double and single quotes)
	const viewBoxMatch = svgString.match(/viewBox\s*=\s*(?:"([^"]+)"|'([^']+)')/);
	if (viewBoxMatch) {
		const value = viewBoxMatch[1] ?? viewBoxMatch[2];
		const parts = value
			.trim()
			.split(/[\s,]+/)
			.map(Number);
		if (parts.length >= 4 && parts[2] > 0 && parts[3] > 0) {
			return { width: parts[2], height: parts[3] };
		}
	}

	// Fallback: width/height attributes (supports both quote styles)
	const widthMatch = svgString.match(
		/\bwidth\s*=\s*(?:"(\d+(?:\.\d+)?)(?:px)?"|'(\d+(?:\.\d+)?)(?:px)?')/,
	);
	const heightMatch = svgString.match(
		/\bheight\s*=\s*(?:"(\d+(?:\.\d+)?)(?:px)?"|'(\d+(?:\.\d+)?)(?:px)?')/,
	);
	if (widthMatch && heightMatch) {
		const w = widthMatch[1] ?? widthMatch[2];
		const h = heightMatch[1] ?? heightMatch[2];
		return { width: parseFloat(w), height: parseFloat(h) };
	}

	// Default fallback
	return { width: 300, height: 150 };
}

/**
 * SVG processing pipeline.
 * Sanitizes the SVG, extracts metadata, generates ThumbHash, and draws the
 * variants. The sanitized SVG itself is always the 'original' variant.
 */
export async function svgPipeline(
	data: ArrayBuffer,
	options: ProcessOptions,
): Promise<PipelineResult> {
	const svgString = new TextDecoder().decode(data);
	const sanitized = sanitizeSvg(svgString);
	const dimensions = extractSvgDimensions(sanitized);
	const sanitizedBuffer = Buffer.from(sanitized);

	const configs = resolveConfigs(
		options.variants ?? (options.avatar ? AVATAR_DEFAULTS.variants : undefined),
	).filter((config) => config.name !== 'original');
	const raster = await rasterize(sanitizedBuffer, configs).catch((error: unknown) => {
		throw decodeError(error, 'image/svg+xml');
	});

	const metadata = {
		file_name: options.file_name ?? null,
		file_extension: 'svg',
		mime_type: 'image/svg+xml',
		file_size: data.byteLength,
		width: dimensions.width,
		height: dimensions.height,
		aspect_ratio:
			dimensions.height > 0
				? Math.round((dimensions.width / dimensions.height) * 1000) / 1000
				: 1,
		has_transparency: true,
		is_animated: false,
		frame_count: 1,
		color_space: 'srgb',
		bit_depth: 8,
		channels: 4,
		exif_orientation: 1,
		has_icc_profile: false,
		density: undefined,
		date_taken: null,
		gps_latitude: null,
		gps_longitude: null,
		format_info: { type: 'svg' },
	};
	const raster_metadata = {
		...metadata,
		width: raster.info.width,
		height: raster.info.height,
	};

	const picture = options.avatar
		? await faceCrop(raster.data, raster_metadata)
		: raster.data;
	const [thumbhash, colors, variants] = await Promise.all([
		generateThumbHash(picture),
		extractColors(raster.data),
		renderVariants(picture, raster_metadata, configs, options.watermark_images),
	]);

	return {
		metadata: { ...metadata, ...colors },
		thumbhash,
		variants: [
			...variants,
			{
				name: 'original',
				data: sanitizedBuffer,
				width: dimensions.width,
				height: dimensions.height,
				mime_type: 'image/svg+xml',
				file_size: sanitizedBuffer.byteLength,
				is_animated: false,
				fit: 'inside',
				watermarked: false,
			},
		],
	};
}
