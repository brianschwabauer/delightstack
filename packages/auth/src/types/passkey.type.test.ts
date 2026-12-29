import { describe, it, expect } from 'vitest';
import {
	parsePasskeyRegistrationResponse,
	parsePasskeyAuthenticationResponse,
} from './passkey.type.js';

describe('parsePasskeyRegistrationResponse', () => {
	const valid = {
		id: 'Y3JlZA',
		rawId: 'Y3JlZA',
		type: 'public-key',
		response: {
			clientDataJSON: 'eyJ0eXBlIjoi',
			attestationObject: 'o2NmbXQ',
			transports: ['internal'],
		},
		clientExtensionResults: {},
	};

	it('parses a browser registration response', () => {
		expect(() => parsePasskeyRegistrationResponse(valid)).not.toThrow();
	});

	it('allows unknown extra fields (loose parsing)', () => {
		expect(() =>
			parsePasskeyRegistrationResponse({
				...valid,
				authenticatorAttachment: 'platform',
				futureField: 'ok',
			}),
		).not.toThrow();
	});

	it('rejects a response missing the attestationObject', () => {
		expect(() =>
			parsePasskeyRegistrationResponse({
				...valid,
				response: { clientDataJSON: 'abc' },
			}),
		).toThrow();
	});

	it('rejects a non public-key credential type', () => {
		expect(() =>
			parsePasskeyRegistrationResponse({ ...valid, type: 'password' }),
		).toThrow();
	});
});

describe('parsePasskeyAuthenticationResponse', () => {
	const valid = {
		id: 'Y3JlZA',
		rawId: 'Y3JlZA',
		type: 'public-key',
		response: {
			clientDataJSON: 'eyJ0eXBlIjoi',
			authenticatorData: 'SZYN5Q',
			signature: 'MEUCIQ',
			userHandle: 'dXNlcl8x',
		},
		clientExtensionResults: {},
	};

	it('parses a browser authentication response', () => {
		expect(() => parsePasskeyAuthenticationResponse(valid)).not.toThrow();
	});

	it('parses without the optional userHandle', () => {
		expect(() =>
			parsePasskeyAuthenticationResponse({
				...valid,
				response: {
					clientDataJSON: 'abc',
					authenticatorData: 'def',
					signature: 'ghi',
				},
			}),
		).not.toThrow();
	});

	it('rejects a response missing the signature', () => {
		expect(() =>
			parsePasskeyAuthenticationResponse({
				...valid,
				response: { clientDataJSON: 'abc', authenticatorData: 'def' },
			}),
		).toThrow();
	});
});
