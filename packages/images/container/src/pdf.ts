import sharp from 'sharp';
import { extractMetadata } from './metadata';
import { extractColors } from './colors';
import {
	resizeVariants,
	encodeVariant,
	generateCompressedOriginal,
	resolveConfigs,
	type GeneratedVariant,
} from './variants';
import { generateThumbHash } from './thumbhash';
import { applyWatermarkToVariant } from './watermark';
import type { ProcessOptions, PipelineResult } from './pipeline';

/**
 * PDF processing pipeline.
 * Renders first page to raster via Sharp's poppler support,
 * then processes through the standard static image pipeline.
 */
export async function pdfPipeline(
	data: ArrayBuffer,
	options: ProcessOptions,
): Promise<PipelineResult> {
	const inputBuffer = Buffer.from(data);

	// Render first page to raster (density = DPI for rasterization)
	const rendered = sharp(inputBuffer, {
		density: 150,
		page: 0,
	});

	const rasterBuffer = await rendered.png().toBuffer();

	// Extract metadata from the rendered raster
	const mimeResult = { mime_type: 'application/pdf', extension: 'pdf' };
	const coreMetadata = await extractMetadata(
		rasterBuffer,
		mimeResult,
		data.byteLength,
		options.file_name ?? null,
	);

	// Override with PDF-specific info
	coreMetadata.mime_type = 'application/pdf';
	coreMetadata.file_extension = 'pdf';

	// Try to get page count from Sharp metadata
	try {
		const pdfMeta = await sharp(inputBuffer).metadata();
		if (pdfMeta.pages) {
			coreMetadata.format_info = { page_count: pdfMeta.pages };
		}
	} catch {
		// Page count extraction failed — not critical
	}

	// Extract colors from rasterized page
	const colors = await extractColors(rasterBuffer);

	// Resolve variant configs (uses shared defaults from pipeline)
	const configs = resolveConfigs(options.variants);

	const keep_original = options.keep_original ?? true;
	const compress_original = options.compress_original ?? true;

	// Generate variants and thumbhash from rasterized page. Same resize →
	// watermark → encode order as the static image pipeline, so a configured
	// watermark is not skipped just because the input was a PDF.
	const [resized, thumbhash] = await Promise.all([
		resizeVariants(rasterBuffer, coreMetadata, configs),
		generateThumbHash(rasterBuffer),
	]);

	const variants: GeneratedVariant[] = [];
	for (const r of resized) {
		const config = configs.find((c) => c.name === r.name);
		if (config?.watermark && r.name !== 'original') {
			const watermarked = await applyWatermarkToVariant(
				r.raw_data,
				{ width: r.width, height: r.height },
				config.watermark,
				options.watermark_images,
			);
			variants.push(await encodeVariant({ ...r, raw_data: watermarked }, true));
		} else {
			variants.push(await encodeVariant(r, false));
		}
	}

	if (compress_original && keep_original) {
		variants.push(
			await generateCompressedOriginal(
				rasterBuffer,
				false,
				options.strip_original_metadata ?? true,
			),
		);
	}

	return {
		metadata: {
			...coreMetadata,
			...colors,
		},
		thumbhash,
		variants,
	};
}
