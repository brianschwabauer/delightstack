import { afterEach, describe, expect, it } from 'vitest';
import { hasOpenOverlay, registerOverlay, type OverlayEntry } from './overlay-stack.js';

const open: OverlayEntry[] = [];
const register = () => {
	const entry = registerOverlay();
	open.push(entry);
	return entry;
};

afterEach(() => {
	for (const entry of open.splice(0)) entry.release();
});

describe('overlay stack', () => {
	it('is empty until an overlay registers', () => {
		expect(hasOpenOverlay()).toBe(false);
		register();
		expect(hasOpenOverlay()).toBe(true);
	});

	it('makes the most recently opened overlay the top one', () => {
		const modal = register();
		expect(modal.isTop()).toBe(true);
		const sheet = register();
		expect(sheet.isTop()).toBe(true);
		expect(modal.isTop()).toBe(false);
	});

	it('hands the top back to the overlay underneath when the top one closes', () => {
		const modal = register();
		const alert = register();
		alert.release();
		expect(modal.isTop()).toBe(true);
		expect(alert.isTop()).toBe(false);
	});

	it('keeps the top when an overlay underneath closes first', () => {
		const modal = register();
		const palette = register();
		modal.release();
		expect(palette.isTop()).toBe(true);
		expect(modal.isTop()).toBe(false);
		palette.release();
		expect(hasOpenOverlay()).toBe(false);
	});

	it('ignores a second release', () => {
		const modal = register();
		const sheet = register();
		modal.release();
		modal.release();
		expect(sheet.isTop()).toBe(true);
		expect(hasOpenOverlay()).toBe(true);
	});
});
