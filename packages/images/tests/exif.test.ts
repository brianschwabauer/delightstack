/**
 * EXIF capture then strip — the privacy contract, pinned against the real
 * pipeline (real sharp, real encoders, no mocks).
 *
 * Capture: GPS and `DateTimeOriginal` are extracted into the metadata result,
 * with `date_taken` always canonical UTC ISO 8601 (`OffsetTimeOriginal`
 * applied when readable, never a passthrough of the EXIF spelling) — consumers
 * compare the stored string lexicographically against UTC boundaries.
 *
 * Strip: the resized variants are fresh encodes from a decoded intermediate
 * and carry no EXIF/XMP/IPTC at all. The compressed 'original' (gated on
 * `compress_original && keep_original`) keeps only its ICC profile by
 * default; `strip_original_metadata: false` is the one path that preserves
 * EXIF/GPS (`keepMetadata()`). A `keep_original: false` caller gets variants
 * with nothing to leak, and the flag must reach the container (the boundary
 * bug these tests hold shut).
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { thumbHashToApproximateAspectRatio } from 'thumbhash';
import { extractMetadata } from '../container/src/metadata';
import { process } from '../container/src/pipeline';

// The container's own dependency tree owns sharp (the package root has no
// copy); resolve it exactly the way `container/src/*` does at runtime.
const requireFromContainer = createRequire(
	new URL('../container/src/pipeline.ts', import.meta.url),
);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const sharp = requireFromContainer('sharp') as typeof import('sharp').default;
const exifReader = requireFromContainer(
	'exif-reader',
) as typeof import('exif-reader').default;

/**
 * Splice an XMP APP1 segment into a JPEG, right after SOI. sharp 0.33 can
 * write EXIF but not XMP, and a strip assertion over metadata that was never
 * present is vacuous — the fixture must actually carry all it claims to.
 */
function withXmpPacket(jpeg: Buffer): Buffer {
	const namespace = 'http://ns.adobe.com/xap/1.0/\0';
	const packet =
		'<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
		'<x:xmpmeta xmlns:x="adobe:ns:meta/">' +
		'<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
		'<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/">' +
		'<dc:creator><rdf:Seq><rdf:li>Probe Author</rdf:li></rdf:Seq></dc:creator>' +
		'</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
	const payload = Buffer.concat([
		Buffer.from(namespace, 'utf8'),
		Buffer.from(packet, 'utf8'),
	]);
	const header = Buffer.alloc(4);
	header[0] = 0xff;
	header[1] = 0xe1; // APP1
	header.writeUInt16BE(payload.length + 2, 2); // length includes its own bytes
	return Buffer.concat([jpeg.subarray(0, 2), header, payload, jpeg.subarray(2)]);
}

/** A JPEG carrying GPS + capture time + an XMP packet, built with real encoders. */
async function exifJpeg(photo_ifd: Record<string, string> = {}): Promise<Buffer> {
	const encoded = await sharp({
		create: { width: 64, height: 48, channels: 3, background: '#3366aa' },
	})
		.jpeg()
		.withExif({
			IFD0: { Make: 'ProbeCam' },
			IFD2: { DateTimeOriginal: '2019:06:12 14:03:00', ...photo_ifd },
			// libvips IFD3 is the GPS IFD: 38°4'12.34"N, 122°52'45.67"W
			IFD3: {
				GPSLatitudeRef: 'N',
				GPSLatitude: '38/1 4/1 1234/100',
				GPSLongitudeRef: 'W',
				GPSLongitude: '122/1 52/1 4567/100',
			},
		})
		.toBuffer();
	return withXmpPacket(encoded);
}

const MIME = { mime_type: 'image/jpeg', extension: 'jpg' };

/** The delightwrite-shaped variant list: nothing named 'original'. */
const TWO_VARIANTS = [
	{ name: 'default', max_dimension: 2048, format: 'avif' as const, quality: 50 },
	{ name: 'thumbnail', max_dimension: 640, format: 'avif' as const, quality: 50 },
];

describe('EXIF capture', () => {
	it('extracts GPS as decimal degrees and DateTimeOriginal as UTC ISO 8601', async () => {
		const jpeg = await exifJpeg();
		const meta = await extractMetadata(jpeg, MIME, jpeg.byteLength);
		expect(meta.gps_latitude).toBeCloseTo(38 + 4 / 60 + 12.34 / 3600, 5);
		expect(meta.gps_longitude).toBeCloseTo(-(122 + 52 / 60 + 45.67 / 3600), 5);
		// No OffsetTimeOriginal: the wall clock stamped as UTC is the best
		// available reading.
		expect(meta.date_taken).toBe('2019-06-12T14:03:00.000Z');
	});

	it('applies OffsetTimeOriginal — a +02:00 wall clock is two hours ahead of UTC', async () => {
		const jpeg = await exifJpeg({ OffsetTimeOriginal: '+02:00' });
		const meta = await extractMetadata(jpeg, MIME, jpeg.byteLength);
		expect(meta.date_taken).toBe('2019-06-12T12:03:00.000Z');
	});

	it('applies a negative offset the other way', async () => {
		const jpeg = await exifJpeg({ OffsetTimeOriginal: '-07:00' });
		const meta = await extractMetadata(jpeg, MIME, jpeg.byteLength);
		expect(meta.date_taken).toBe('2019-06-12T21:03:00.000Z');
	});

	it('treats an unreadable or impossible offset as absent, never as a guess', async () => {
		// (An empty string cannot be embedded — sharp refuses it at write time.)
		for (const offset of ['+99:00', '+02:99', 'PST', '0200']) {
			const jpeg = await exifJpeg({ OffsetTimeOriginal: offset });
			const meta = await extractMetadata(jpeg, MIME, jpeg.byteLength);
			expect(meta.date_taken).toBe('2019-06-12T14:03:00.000Z');
		}
	});

	it('an image with no EXIF captures nothing and stores nothing', async () => {
		const plain = await sharp({
			create: { width: 32, height: 32, channels: 3, background: '#222222' },
		})
			.jpeg()
			.toBuffer();
		const meta = await extractMetadata(plain, MIME, plain.byteLength);
		expect(meta.date_taken).toBeNull();
		expect(meta.gps_latitude).toBeNull();
		expect(meta.gps_longitude).toBeNull();
	});
});

describe('EXIF strip', () => {
	it('keep_original:false emits only the configured variants, each with zero metadata', async () => {
		const jpeg = await exifJpeg({ OffsetTimeOriginal: '+02:00' });
		// The absence assertions below are only as strong as the presence here:
		// the fixture really does carry both EXIF and an XMP packet going in.
		const input_meta = await sharp(jpeg).metadata();
		expect(input_meta.exif).toBeDefined();
		expect(input_meta.xmp).toBeDefined();
		const result = await process(
			jpeg.buffer.slice(
				jpeg.byteOffset,
				jpeg.byteOffset + jpeg.byteLength,
			) as ArrayBuffer,
			{
				variants: TWO_VARIANTS,
				compress_original: true,
				keep_original: false,
			},
		);

		// The record still knows where and when — capture happened first.
		expect(result.metadata.gps_latitude).not.toBeNull();
		expect(result.metadata.date_taken).toBe('2019-06-12T12:03:00.000Z');

		// No fabricated 'original': the one metadata-preserving encode path
		// is gated on compress_original && keep_original.
		expect(result.variants.map((variant) => variant.name).sort()).toEqual([
			'default',
			'thumbnail',
		]);

		// And the stored bytes carry nothing — EXIF, XMP, IPTC all absent.
		for (const variant of result.variants) {
			const out = await sharp(Buffer.from(variant.data)).metadata();
			expect(out.exif, `${variant.name} exif`).toBeUndefined();
			expect(out.xmp, `${variant.name} xmp`).toBeUndefined();
			expect(out.iptc, `${variant.name} iptc`).toBeUndefined();
		}
	});

	it('keep_original:true strips EXIF/GPS/XMP from the compressed original by default, keeping its ICC profile and orientation', async () => {
		// withMetadata keeps the fixture's EXIF (GPS included) and XMP
		const jpeg = await sharp(await exifJpeg())
			.withMetadata({ orientation: 6 })
			.withIccProfile('p3')
			.jpeg()
			.toBuffer();
		const input_meta = await sharp(jpeg).metadata();
		expect(input_meta.exif).toBeDefined();
		expect(input_meta.xmp).toBeDefined();
		expect(input_meta.icc).toBeDefined();
		expect(input_meta.orientation).toBe(6);

		const result = await process(
			jpeg.buffer.slice(
				jpeg.byteOffset,
				jpeg.byteOffset + jpeg.byteLength,
			) as ArrayBuffer,
			{
				variants: TWO_VARIANTS,
				compress_original: true,
				keep_original: true,
			},
		);
		const original = result.variants.find((variant) => variant.name === 'original');
		expect(original).toBeDefined();
		const out = await sharp(Buffer.from(original!.data)).metadata();
		expect(out.exif).toBeUndefined();
		expect(out.xmp).toBeUndefined();
		expect(out.icc).toBeDefined();
		// Orientation 6 (rotate 90°) is baked into the pixels: 64x48 → 48x64
		expect(out.orientation ?? 1).toBe(1);
		expect([original!.width, original!.height]).toEqual([48, 64]);
		// The record still knows where the photo was taken
		expect(result.metadata.gps_latitude).not.toBeNull();
	});

	it('strip_original_metadata:false is the deliberate exception — the compressed original keeps its EXIF', async () => {
		const jpeg = await exifJpeg();
		const result = await process(
			jpeg.buffer.slice(
				jpeg.byteOffset,
				jpeg.byteOffset + jpeg.byteLength,
			) as ArrayBuffer,
			{
				variants: TWO_VARIANTS,
				compress_original: true,
				keep_original: true,
				strip_original_metadata: false,
			},
		);
		const original = result.variants.find((variant) => variant.name === 'original');
		expect(original).toBeDefined();
		const out = await sharp(Buffer.from(original!.data)).metadata();
		// keepMetadata() preserved the block — which is exactly why a caller
		// discarding originals must say so across the container boundary.
		expect(out.exif).toBeDefined();
		// The resized variants still strip regardless of keep_original.
		for (const variant of result.variants) {
			if (variant.name === 'original') continue;
			const stripped = await sharp(Buffer.from(variant.data)).metadata();
			expect(stripped.exif, `${variant.name} exif`).toBeUndefined();
		}
	});
});

describe('EXIF orientation', () => {
	const RED = { r: 220, g: 30, b: 30 };
	const BLUE = { r: 30, g: 30, b: 220 };

	/**
	 * A phone-style JPEG: the picture is upright when shown as 300x420, left
	 * half red and right half blue, but it is stored turned on its side (420x300)
	 * with EXIF orientation 6 saying how to turn it back. 5:7 because thumbhash
	 * stores its aspect ratio in sevenths.
	 */
	async function sidewaysJpeg(): Promise<Buffer> {
		const red_half = await sharp({
			create: { width: 150, height: 420, channels: 3, background: RED },
		})
			.png()
			.toBuffer();
		const upright = await sharp({
			create: { width: 300, height: 420, channels: 3, background: BLUE },
		})
			.composite([{ input: red_half, left: 0, top: 0 }])
			.png()
			.toBuffer();
		const stored = await sharp(upright).rotate(270).png().toBuffer();
		return sharp(stored)
			.jpeg({ quality: 95 })
			.withExif({
				IFD0: { Make: 'ProbeCam' },
				IFD3: {
					GPSLatitudeRef: 'N',
					GPSLatitude: '38/1 4/1 1234/100',
					GPSLongitudeRef: 'W',
					GPSLongitude: '122/1 52/1 4567/100',
				},
			})
			.withMetadata({ orientation: 6 })
			.toBuffer();
	}

	function arrayBufferOf(buffer: Buffer): ArrayBuffer {
		return buffer.buffer.slice(
			buffer.byteOffset,
			buffer.byteOffset + buffer.byteLength,
		) as ArrayBuffer;
	}

	/** The color of one pixel, read from any encoded picture */
	async function pixelAt(data: Buffer | Uint8Array, x: number, y: number) {
		const { data: raw, info } = await sharp(Buffer.from(data))
			.removeAlpha()
			.raw()
			.toBuffer({ resolveWithObject: true });
		const offset = (y * info.width + x) * info.channels;
		return { r: raw[offset], g: raw[offset + 1], b: raw[offset + 2] };
	}

	it('the fixture really is stored sideways with orientation 6', async () => {
		const meta = await sharp(await sidewaysJpeg()).metadata();
		expect(meta.orientation).toBe(6);
		expect([meta.width, meta.height]).toEqual([420, 300]);
	});

	it('the thumbhash has the upright aspect ratio of the variants', async () => {
		const result = await process(arrayBufferOf(await sidewaysJpeg()), {
			variants: TWO_VARIANTS,
			keep_original: false,
		});
		const variant = result.variants.find((entry) => entry.name === 'default')!;
		expect([variant.width, variant.height]).toEqual([300, 420]);
		const ratio = thumbHashToApproximateAspectRatio(
			new Uint8Array(Buffer.from(result.thumbhash, 'base64')),
		);
		expect(Math.abs(ratio - variant.width / variant.height)).toBeLessThan(0.05);
	});

	it('the avatar is cropped from the upright picture', async () => {
		const result = await process(arrayBufferOf(await sidewaysJpeg()), { avatar: true });
		const avatar = result.variants.find((entry) => entry.name === 'thumbnail')!;
		expect([avatar.width, avatar.height]).toEqual([300, 300]);
		// Upright, the left side is red and the right side blue; sideways it
		// would be blue along the top and red along the bottom.
		const top_left = await pixelAt(avatar.data, 10, 10);
		const top_right = await pixelAt(avatar.data, 289, 10);
		expect(top_left.r).toBeGreaterThan(150);
		expect(top_left.b).toBeLessThan(100);
		expect(top_right.b).toBeGreaterThan(150);
		expect(top_right.r).toBeLessThan(100);
	});

	it('turning the picture upright keeps EXIF for strip_original_metadata:false', async () => {
		const result = await process(arrayBufferOf(await sidewaysJpeg()), {
			variants: TWO_VARIANTS,
			compress_original: true,
			keep_original: true,
			strip_original_metadata: false,
		});
		const original = result.variants.find((entry) => entry.name === 'original')!;
		expect([original.width, original.height]).toEqual([300, 420]);
		const out = await sharp(Buffer.from(original.data)).metadata();
		expect(out.exif).toBeDefined();
		expect(out.orientation ?? 1).toBe(1);
		const parsed = exifReader(out.exif!);
		expect(parsed.GPSInfo?.GPSLatitudeRef).toBe('N');
		expect(result.metadata.exif_orientation).toBe(6);
		expect([result.metadata.width, result.metadata.height]).toEqual([300, 420]);
	});
});
