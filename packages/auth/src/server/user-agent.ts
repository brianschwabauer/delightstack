import type { UserSessionMeta } from '../types/index.js';

/**
 * Browsers by the token each puts in its user agent. Order matters: nearly all of them
 * also claim to be Chrome and Safari, so the specific ones come first.
 */
const BROWSERS: [name: string, pattern: RegExp][] = [
	['Edge', /\bEdg(?:e|A|iOS)?\//],
	['Opera', /\b(?:OPR|OPiOS|Opera)\b/],
	['Samsung Internet', /\bSamsungBrowser\//],
	['Vivaldi', /\bVivaldi\//],
	['DuckDuckGo', /\b(?:DuckDuckGo|Ddg)\//],
	['Firefox', /\b(?:Firefox|FxiOS)\//],
	['Chrome', /\b(?:Chrome|CriOS|Chromium)\//],
	['Safari', /\bVersion\/[\d.]+.*\bSafari\//],
];

/** Phones and Android claim Linux, and iOS claims "like Mac OS X", so those come first. */
const SYSTEMS: [name: string, pattern: RegExp][] = [
	['iPadOS', /\biPad\b/],
	['iOS', /\b(?:iPhone|iPod)\b/],
	['Android', /\bAndroid\b/],
	['Windows', /\bWindows\b/],
	['ChromeOS', /\bCrOS\b/],
	['macOS', /\bMac(?:intosh| OS X)\b/],
	['Linux', /\b(?:Linux|X11)\b/],
];

/**
 * The browser, operating system and device behind a `User-Agent` header, for a list of
 * signed-in devices to name them ("Safari on iPhone"). Anything it can't tell is left
 * out: an API client has none of the three.
 *
 * `device` is only set for a phone or tablet. An iPad asking for desktop sites (its
 * default) sends the same header as a Mac, so it reads as macOS.
 */
export function describeUserAgent(
	user_agent: string | undefined,
): Pick<UserSessionMeta, 'browser' | 'os' | 'device'> {
	if (!user_agent) return {};
	const browser = BROWSERS.find(([, pattern]) => pattern.test(user_agent))?.[0];
	const os = SYSTEMS.find(([, pattern]) => pattern.test(user_agent))?.[0];

	let device: string | undefined;
	if (os === 'iPadOS') device = 'iPad';
	else if (os === 'iOS') device = /\biPod\b/.test(user_agent) ? 'iPod' : 'iPhone';
	// Chrome on Android says "Mobile" on a phone and leaves it out on a tablet
	else if (os === 'Android') {
		device = /\bMobile\b/.test(user_agent) ? 'Android phone' : 'Android tablet';
	}

	return { ...(browser && { browser }), ...(os && { os }), ...(device && { device }) };
}
