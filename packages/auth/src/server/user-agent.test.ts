import { describe, expect, it } from 'vitest';
import { describeUserAgent } from './user-agent.js';

const APPLE = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0';

describe('describeUserAgent', () => {
	it.each([
		[
			'Chrome on Windows',
			`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36`,
			{ browser: 'Chrome', os: 'Windows' },
		],
		[
			'Edge, which also says Chrome and Safari',
			`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36 Edg/143.0.0.0`,
			{ browser: 'Edge', os: 'Windows' },
		],
		[
			'Safari on a Mac',
			`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${APPLE} Version/18.5 Safari/605.1.15`,
			{ browser: 'Safari', os: 'macOS' },
		],
		[
			'Safari on an iPhone, which also says Mac OS X',
			`Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) ${APPLE} Version/18.5 Mobile/15E148 Safari/604.1`,
			{ browser: 'Safari', os: 'iOS', device: 'iPhone' },
		],
		[
			'Chrome on an iPhone',
			`Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) ${APPLE} CriOS/143.0.0.0 Mobile/15E148 Safari/604.1`,
			{ browser: 'Chrome', os: 'iOS', device: 'iPhone' },
		],
		[
			'an iPad asking for mobile sites',
			`Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) ${APPLE} Version/18.5 Mobile/15E148 Safari/604.1`,
			{ browser: 'Safari', os: 'iPadOS', device: 'iPad' },
		],
		[
			'Chrome on an Android phone, which also says Linux',
			`Mozilla/5.0 (Linux; Android 10; K) ${CHROME} Mobile Safari/537.36`,
			{ browser: 'Chrome', os: 'Android', device: 'Android phone' },
		],
		[
			'Samsung Internet on a tablet',
			`Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Safari/537.36`,
			{ browser: 'Samsung Internet', os: 'Android', device: 'Android tablet' },
		],
		[
			'Firefox on Linux',
			'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0',
			{ browser: 'Firefox', os: 'Linux' },
		],
		[
			'a Chromebook',
			`Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${CHROME} Safari/537.36`,
			{ browser: 'Chrome', os: 'ChromeOS' },
		],
	])('names %s', (_name, user_agent, expected) => {
		expect(describeUserAgent(user_agent)).toEqual(expected);
	});

	it('leaves out what it cannot tell', () => {
		expect(describeUserAgent(undefined)).toEqual({});
		expect(describeUserAgent('')).toEqual({});
		expect(describeUserAgent('curl/8.9.1')).toEqual({});
	});
});
