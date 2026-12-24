/**
 * Which picture comes out for which input and format, run through the real
 * pipeline (real sharp, no mocks).
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { process, type ProcessOptions } from '../container/src/pipeline';
import type { VariantConfig } from '../container/src/variants';

// Only the container has sharp; resolve it the way container/src does.
const requireFromContainer = createRequire(
	new URL('../container/src/pipeline.ts', import.meta.url),
);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const sharp = requireFromContainer('sharp') as typeof import('sharp').default;

const RED = [255, 0, 0];

/** A real iPhone-style photo: HEVC in a HEIF container, 64×48, made by `heif-enc` */
const HEIC =
	'AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAX1tZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAImlsb2MAAAAAREAAAQABAAAAAAGhAAEAAAAAAAAAGgAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGh2YzEAAAAA/WlwcnAAAADdaXBjbwAAAHZodmNDAQNwAAAAAAAAAAAAHvAA/P34+AAADwMgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQCEAAQAqQgEBA3AAAAMAkAAAAwAAAwAeoCCBBZbq5Ka5uAhoMCAAAAMAIAAAAwAhIgABAAZEAcFzwIkAAAATY29scm5jbHgAAQANAAaAAAAAFGlzcGUAAAAAAAAAQAAAAEAAAAAoY2xhcAAAAEAAAAABAAAAMAAAAAEAAAAAAAAAAv////AAAAACAAAAEHBpeGkAAAAAAwgICAAAABhpcG1hAAAAAAAAAAEAAQWBAgMFhAAAACJtZGF0AAAAFigBr1jm9Oq//9hK5Hyo9/9a9nkanfA=';

function run(input: Buffer | string, options: ProcessOptions) {
	const bytes = new Uint8Array(Buffer.from(input));
	return process(bytes.buffer, options);
}

/** Every variant asked for, by name, without the re-encoded original */
async function variantsOf(
	input: Buffer | string,
	variants: VariantConfig[] | undefined,
	options: ProcessOptions = {},
) {
	const result = await run(input, { variants, compress_original: false, ...options });
	return Object.fromEntries(result.variants.map((variant) => [variant.name, variant]));
}

async function pixelAt(data: Buffer, left: number, top: number): Promise<number[]> {
	const { data: pixel } = await sharp(data)
		.extract({ left, top, width: 1, height: 1 })
		.raw()
		.toBuffer({ resolveWithObject: true });
	return [...pixel];
}

/** Encoders shift a color by a few levels */
function expectColor(actual: number[], expected: number[], tolerance = 12) {
	const far = expected.some((value, i) => Math.abs(value - actual[i]) > tolerance);
	expect(far, `${actual.join()} should be close to ${expected.join()}`).toBe(false);
}

/** Two frames, all red then all blue, 120×80 */
const ANIMATIONS = {
	gif: 'R0lGODlheABQAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAeABQAAACcYSPqcvtD6OctNqLs968+w+G4kiW5omm6sq27gvH8kzX9o3n+s73/g8MCofEovGITCqXzKbzCY1Kp9Sq9YrNarfcrvcLDovH5LL5jE6r1+y2+w2Py+f0uv2Oz+v3/L7/DxgoOEhYaHiImKi4yNjo2FAAACH5BAAKAAAALAAAAAB4AFAAgAAA/wAAAAJxhI+py+0Po5y02ouz3rz7D4biSJbmiabqyrbuC8fyTNf2jef6zvf+DwwKh8Si8YhMKpfMpvMJjUqn1Kr1is1qt9yu9wsOi8fksvmMTqvX7Lb7DY/L5/S6/Y7P6/f8vv8PGCg4SFhoeIiYqLjI2OjYUAAAOw==',
	webp: 'UklGRpAAAABXRUJQVlA4WAoAAAACAAAAdwAATwAAQU5JTQYAAAD/////AABBTk1GLgAAAAAAAAAAAHcAAE8AAGQAAAJWUDhMFgAAAC93wBMABxD9j/6HAUgI//dLEf1PXQFBTk1GLgAAAAAAAAAAAHcAAE8AAGQAAABWUDhMFgAAAC93wBMABxDR//6HAUgI//dLEf1PXQE=',
};

function animation(format: 'gif' | 'webp'): Buffer {
	return Buffer.from(ANIMATIONS[format], 'base64');
}

const FORMATS = ['jpeg', 'png', 'avif', 'webp'] as const;
const EVERY_FORMAT: VariantConfig[] = FORMATS.map((format) => ({
	name: format,
	max_dimension: 60,
	format,
	fit: 'inside',
}));

describe('SVG', () => {
	// Left half red, right half see-through
	const drawing =
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="20" height="20" fill="#f00"/></svg>';

	it('draws every variant asked for, next to the sanitized SVG', async () => {
		const variants = await variantsOf(drawing, EVERY_FORMAT);
		expect(Object.keys(variants).sort()).toEqual([...FORMATS, 'original'].sort());
		for (const format of FORMATS) {
			expect(variants[format]).toMatchObject({
				mime_type: `image/${format}`,
				width: 60,
				height: 30,
			});
			expectColor((await pixelAt(variants[format].data, 10, 15)).slice(0, 3), RED);
		}
		expect(variants.original).toMatchObject({
			mime_type: 'image/svg+xml',
			width: 40,
			height: 20,
		});
	});

	it('draws a small SVG at the size asked for, sharp instead of scaled up', async () => {
		const { large, thumbnail } = await variantsOf(drawing, [
			{ name: 'large', max_dimension: 1600, format: 'png', fit: 'inside' },
			{ name: 'thumbnail', max_dimension: 300, format: 'png', fit: 'cover' },
		]);
		expect([large.width, large.height]).toEqual([1600, 800]);
		expect([thumbnail.width, thumbnail.height]).toEqual([600, 300]);
		// The edge between red and see-through is a pixel or two wide, not a blur
		expectColor(await pixelAt(large.data, 796, 400), [...RED, 255], 0);
		expect((await pixelAt(large.data, 804, 400))[3]).toBe(0);
	});

	it('fills the picture to its edges', async () => {
		const full = drawing.replace('width="20" height="20"', 'width="40" height="20"');
		for (const max_dimension of [100, 640, 1366, 2048]) {
			const { picture } = await variantsOf(full, [
				{ name: 'picture', max_dimension, format: 'png', fit: 'inside' },
			]);
			expect([picture.width, picture.height]).toEqual([max_dimension, max_dimension / 2]);
			for (const left of [0, max_dimension - 1]) {
				expectColor(await pixelAt(picture.data, left, 10), [...RED, 255], 0);
			}
		}
	});

	it('reaches the size asked for from a fraction of a pixel', async () => {
		for (const width of ['10.6', '3.3', '299.5']) {
			const icon = drawing.replace(
				'viewBox="0 0 40 20"',
				`width="${width}" height="${Number(width) / 2}" viewBox="0 0 40 20"`,
			);
			const { picture } = await variantsOf(icon, [
				{ name: 'picture', max_dimension: 2048, format: 'png', fit: 'inside' },
			]);
			expect([picture.width, picture.height]).toEqual([2048, 1024]);
		}
	});

	it('draws an SVG that declares a huge size', async () => {
		const huge = drawing.replace('viewBox', 'width="40000" height="20000" viewBox');
		const { small } = await variantsOf(huge, [
			{ name: 'small', max_dimension: 100, format: 'png', fit: 'inside' },
		]);
		expect([small.width, small.height]).toEqual([100, 50]);
	});

	it('uses the default variants when none are named, and a square for an avatar', async () => {
		expect(Object.keys(await variantsOf(drawing, undefined)).sort()).toEqual([
			'default',
			'original',
			'thumbnail',
		]);
		const { thumbnail } = await variantsOf(drawing, undefined, { avatar: true });
		expect([thumbnail.width, thumbnail.height]).toEqual([640, 640]);
	});

	it('fails as corrupted when it cannot be drawn', async () => {
		await expect(
			variantsOf('<svg xmlns="http://www.w3.org/2000/svg"><g></svg>', EVERY_FORMAT),
		).rejects.toMatchObject({ code: 'CORRUPTED_FILE' });
	});
});

describe('animations', () => {
	it.each(['gif', 'webp'] as const)(
		'gives a still of the first frame of a %s in the still format asked for',
		async (format) => {
			const variants = await variantsOf(animation(format), EVERY_FORMAT);
			for (const name of ['jpeg', 'png', 'avif']) {
				expect(variants[name]).toMatchObject({
					mime_type: `image/${name}`,
					is_animated: false,
					width: 60,
					height: 40,
				});
				expect((await sharp(variants[name].data).metadata()).pages ?? 1).toBe(1);
				expectColor((await pixelAt(variants[name].data, 30, 20)).slice(0, 3), RED);
			}
			expect(variants.webp).toMatchObject({ mime_type: 'image/webp', is_animated: true });
			expect((await sharp(variants.webp.data).metadata()).pages).toBe(2);
		},
	);

	it('stays animated when no variants are named', async () => {
		const { default: full, thumbnail } = await variantsOf(animation('gif'), undefined);
		for (const variant of [full, thumbnail]) {
			expect(variant).toMatchObject({ mime_type: 'image/webp', is_animated: true });
		}
	});

	it('crops the still of an avatar to a square', async () => {
		const { still } = await variantsOf(
			animation('gif'),
			[{ name: 'still', max_dimension: 40, format: 'png', fit: 'cover' }],
			{ avatar: true },
		);
		expect([still.width, still.height]).toEqual([40, 40]);
	});
});

describe('the background of a JPEG', () => {
	const clear = () =>
		sharp({
			create: {
				width: 40,
				height: 40,
				channels: 4,
				background: { r: 0, g: 0, b: 0, alpha: 0 },
			},
		})
			.png()
			.toBuffer();
	const jpeg = (background?: string): VariantConfig => ({
		name: 'photo',
		max_dimension: 40,
		format: 'jpeg',
		background,
	});

	it.each([
		[undefined, [255, 255, 255]],
		['#336699', [0x33, 0x66, 0x99]],
		['rebeccapurple', [0x66, 0x33, 0x99]],
		['oklch(0.628 0.2577 29.23)', RED],
	])('%s fills the see-through parts', async (background, expected) => {
		const { photo } = await variantsOf(await clear(), [jpeg(background)]);
		expectColor(await pixelAt(photo.data, 20, 20), expected as number[]);
	});

	it('leaves the other formats see-through', async () => {
		const { photo } = await variantsOf(await clear(), [
			{ ...jpeg('#336699'), format: 'png' },
		]);
		expect((await pixelAt(photo.data, 20, 20))[3]).toBe(0);
	});

	it('says which variant has a background that is not a color', async () => {
		await expect(variantsOf(await clear(), [jpeg('nope')])).rejects.toThrow(
			"Variant 'photo': 'nope' is not a CSS color",
		);
	});
});

describe('files that cannot be read', () => {
	it('a photo cut off halfway is corrupted', async () => {
		const noise = await sharp({
			create: {
				width: 400,
				height: 400,
				channels: 3,
				background: '#888888',
				noise: { type: 'gaussian', mean: 128, sigma: 60 },
			},
		})
			.jpeg()
			.toBuffer();
		await expect(
			variantsOf(noise.subarray(0, noise.length / 2), EVERY_FORMAT),
		).rejects.toMatchObject({ code: 'CORRUPTED_FILE' });
	});

	it('an HEVC photo (HEIC from an iPhone) is an unsupported format', async () => {
		await expect(
			variantsOf(Buffer.from(HEIC, 'base64'), EVERY_FORMAT),
		).rejects.toMatchObject({
			code: 'UNSUPPORTED_FORMAT',
			details: { compression: 'hevc' },
		});
	});

	it('a format sharp has no decoder for is unsupported, not corrupted', async () => {
		await expect(variantsOf('%PDF-1.4\n%%EOF\n', EVERY_FORMAT)).rejects.toMatchObject({
			code: 'UNSUPPORTED_FORMAT',
		});
	});
});
