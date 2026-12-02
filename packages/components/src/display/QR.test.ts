/**
 * Past version-40 capacity the encoder used to fall back to version 40 and
 * truncate the data, drawing a code that scans as something else. It now
 * refuses, and the component shows why instead of a broken code.
 */
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import QR from './QR.svelte';

describe('QR capacity', () => {
	it('renders a code for data that fits', () => {
		const { body } = render(QR, { props: { value: 'https://example.com' } });
		expect(body).toContain('<svg');
		expect(body).not.toContain('role="alert"');
	});

	it('renders an error instead of a truncated code when the data is too long', () => {
		// Level M holds 2331 bytes at version 40
		const { body } = render(QR, { props: { value: 'x'.repeat(3000) } });
		expect(body).not.toContain('<svg');
		expect(body).toContain('role="alert"');
		expect(body).toContain('Too much data for a QR code');
	});

	it('measures capacity at the level actually used', () => {
		// 2000 bytes fit at L (2953) and M (2331) but not at H (1273), which a logo forces
		const value = 'x'.repeat(2000);
		expect(render(QR, { props: { value, level: 'L' } }).body).toContain('<svg');
		const with_logo = render(QR, { props: { value, logo: '/logo.png' } }).body;
		expect(with_logo).toContain('level H');
	});
});
