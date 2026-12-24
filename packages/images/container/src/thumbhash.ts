import sharp from 'sharp';
import { rgbaToThumbHash } from 'thumbhash';

/**
 * Generate a ThumbHash from a Sharp instance.
 * Returns a base64-encoded string (~33 chars).
 */
export async function generateThumbHash(input: Buffer | ArrayBuffer): Promise<string> {
	const inputBuffer = Buffer.isBuffer(input) ? input : Buffer.from(new Uint8Array(input));

	const preview = await sharp(inputBuffer)
		.resize(100, 100, { fit: 'inside' })
		.ensureAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });

	const hash = rgbaToThumbHash(preview.info.width, preview.info.height, preview.data);

	return Buffer.from(hash).toString('base64');
}
