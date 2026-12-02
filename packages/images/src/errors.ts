import { DelightError } from '@delightstack/utilities';
import type { ErrorCode } from './types.js';

/** Status code mapping for image error codes */
function statusForCode(code: ErrorCode): number {
	switch (code) {
		case 'FILE_TOO_LARGE':
		case 'DIMENSIONS_TOO_LARGE':
		case 'UNSUPPORTED_FORMAT':
		case 'TOO_MANY_FRAMES':
		case 'CORRUPTED_FILE':
		case 'SVG_MALICIOUS':
			return 400;
		case 'FILE_NOT_FOUND':
			return 404;
		case 'PROCESSING_TIMEOUT':
			return 504;
		case 'CONTAINER_UNAVAILABLE':
			return 503;
		case 'INTERNAL_ERROR':
		default:
			return 500;
	}
}

/** User-facing message for each image error code */
const MESSAGES: Record<ErrorCode, string> = {
	FILE_NOT_FOUND: 'Image file not found',
	FILE_TOO_LARGE: 'Image file is too large',
	DIMENSIONS_TOO_LARGE: 'Image dimensions are too large',
	UNSUPPORTED_FORMAT: 'Unsupported image format',
	TOO_MANY_FRAMES: 'Animated image has too many frames',
	CORRUPTED_FILE: 'Image file is corrupt or unreadable',
	SVG_MALICIOUS: 'SVG contains unsafe content',
	PROCESSING_TIMEOUT: 'Image processing timed out',
	CONTAINER_UNAVAILABLE: 'Image processor is unavailable',
	INTERNAL_ERROR: 'Image processing failed',
};

/**
 * Construct a DelightError for a given image error code. The message is a
 * readable sentence; the structured details go to `detail` as JSON.
 */
export function createError(
	code: ErrorCode,
	details?: Record<string, unknown>,
): DelightError {
	return new DelightError({
		message: MESSAGES[code] ?? MESSAGES.INTERNAL_ERROR,
		status: statusForCode(code),
		code,
		detail: details ? JSON.stringify(details) : undefined,
	});
}
