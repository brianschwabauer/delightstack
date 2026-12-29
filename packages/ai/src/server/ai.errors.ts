import { DelightError } from '@delightstack/utilities';
import type { AiErrorCode } from '../types/index.js';

/** Status code mapping for AI error codes */
function statusForCode(code: AiErrorCode): number {
	switch (code) {
		case 'RATE_LIMITED':
			return 429;
		case 'MODEL_NOT_FOUND':
			return 404;
		case 'PROVIDER_ERROR':
		case 'GATEWAY_ERROR':
			return 502;
		case 'STREAM_INTERRUPTED':
		case 'EMBEDDING_FAILED':
		case 'INTERNAL_ERROR':
		default:
			return 500;
	}
}

/** The message each code carries when the caller gives none */
const MESSAGES: Record<AiErrorCode, string> = {
	PROVIDER_ERROR: 'The AI provider returned an error',
	GATEWAY_ERROR: 'AI Gateway error',
	RATE_LIMITED: 'The AI provider is rate limiting requests, try again shortly',
	MODEL_NOT_FOUND: 'The AI provider does not have this model',
	STREAM_INTERRUPTED: 'The stream was interrupted',
	EMBEDDING_FAILED: 'Embedding generation failed',
	INTERNAL_ERROR: 'Internal AI error',
};

/** Construct a DelightError for a given AI error code */
export function createAiError(
	code: AiErrorCode,
	details?: Record<string, unknown>,
): DelightError {
	const message = typeof details?.message === 'string' ? details.message : MESSAGES[code];
	const detail = details ? JSON.stringify(details) : undefined;
	const status =
		typeof details?.status === 'number' ? details.status : statusForCode(code);

	return new DelightError({
		message,
		status,
		code,
		detail,
	});
}
