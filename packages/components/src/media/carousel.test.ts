import { describe, expect, it } from 'vitest';
import { normalizeCarouselItem, wheelZooms } from './carousel.js';

describe('normalizeCarouselItem', () => {
	it('keeps a custom item that has no src', () => {
		expect(normalizeCarouselItem({ id: 'picker', type: 'custom', src: '' })).toEqual({
			id: 'picker',
			type: 'custom',
			src: '',
		});
		expect(normalizeCarouselItem({ id: 'picker', type: 'custom' })).toEqual({
			id: 'picker',
			type: 'custom',
			src: '',
		});
	});

	it('still drops a media item that has no src', () => {
		expect(normalizeCarouselItem({ id: 'photo', src: '' })).toBeUndefined();
		expect(normalizeCarouselItem({ id: 'clip', type: 'video' })).toBeUndefined();
	});
});

describe('wheelZooms', () => {
	it('zooms on every wheel by default', () => {
		expect(wheelZooms({ ctrlKey: false }, true, false)).toBe(true);
	});

	it('lets the page scroll when wheel zoom is off', () => {
		expect(wheelZooms({ ctrlKey: false }, false, false)).toBe(false);
	});

	it('still zooms on a pinch or Ctrl + wheel when wheel zoom is off', () => {
		expect(wheelZooms({ ctrlKey: true }, false, false)).toBe(true);
	});

	it('zooms fullscreen, where there is no page to scroll', () => {
		expect(wheelZooms({ ctrlKey: false }, false, true)).toBe(true);
	});
});
