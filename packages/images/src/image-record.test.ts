import { describe, expectTypeOf, it } from 'vitest';
import type { ErrorCode, ImageRecord } from './index.js';

// `pnpm check` is what fails here when the type loses a field of the image table
describe('ImageRecord', () => {
	it('says why processing failed', () => {
		expectTypeOf<ImageRecord['error_code']>().toEqualTypeOf<
			ErrorCode | null | undefined
		>();
	});
});
