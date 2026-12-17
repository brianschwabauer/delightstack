import { describe, expect, it } from 'vitest';
import { normalizeCarouselItem } from './carousel.js';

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
