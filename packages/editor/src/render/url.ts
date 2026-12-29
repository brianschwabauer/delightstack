/**
 * The one URL policy for everything the editor reads out of a document:
 * link marks, media sources, file downloads and embeds. Zero-dependency so
 * the worker-safe renderer and the schema can share it with the editor.
 *
 * - `link`  — `http:`, `https:`, `mailto:`, `tel:` and relative URLs
 * - `image` — `http:`, `https:`, relative, plus the `blob:` previews and
 *             `data:image/` sources the editor itself produces
 * - `media` — `http:`, `https:`, relative and `blob:` (video, audio)
 * - `embed` — `https://` with a host only, since the source becomes an iframe
 *
 * Anything else (`javascript:`, `vbscript:`, `data:text/html`, …) is
 * rejected.
 */
export type URLKind = 'link' | 'image' | 'media' | 'embed';

const LINK_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);
const IMAGE_SCHEMES = new Set(['http', 'https', 'blob']);
const MEDIA_SCHEMES = new Set(['http', 'https', 'blob']);

export function isSafeURL(value: unknown, kind: URLKind = 'link'): boolean {
	if (typeof value !== 'string') return false;
	// Browsers drop tabs and newlines anywhere in a URL and strip leading
	// control characters and spaces, so `java\tscript:` and ` javascript:`
	// both run. Check the string the browser will actually act on; dropping
	// every control/space character over-approximates that, which can only
	// make the check stricter.
	// oxlint-disable-next-line no-control-regex -- matching control characters is the point
	const cleaned = value.replace(/[\u0000- \u007f]/g, '');
	if (!cleaned) return false;
	const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(cleaned)?.[1]?.toLowerCase();
	// No scheme: a relative URL (`/path`, `#anchor`, `?q`, `page.html`). An
	// iframe would resolve it against the host page, so embeds need https.
	if (!scheme) return kind !== 'embed';
	switch (kind) {
		case 'link':
			return LINK_SCHEMES.has(scheme);
		case 'image':
			return (
				IMAGE_SCHEMES.has(scheme) || (scheme === 'data' && /^data:image\//i.test(cleaned))
			);
		case 'media':
			return MEDIA_SCHEMES.has(scheme);
		case 'embed':
			// `https:/path` and `https:path` have no authority, so an iframe
			// on an https page resolves them against the host page.
			return /^https:\/\/[^/\\?#@:]/i.test(cleaned);
	}
}
