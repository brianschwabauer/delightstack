/**
 * SVG sanitization — pure string transforms, no sharp, so it is unit-testable
 * outside the container (see tests/svg-sanitize.test.ts).
 *
 * The threat model: a served SVG is a document. Scripts and event handlers are
 * execution; external references (href, <use>, CSS url(), @import) are network
 * beacons and cross-origin reads. Serving behind a sandboxed CSP is the
 * consumer's load-bearing defence — this sanitizer is the belt that removes
 * what it can find, and it throws SVG_MALICIOUS for content that is
 * unambiguously hostile (javascript:/data:text/html URLs, DTD entities) or
 * that still holds something dangerous once removal has run to a fixed point.
 */

/**
 * An optional XML namespace prefix. `<x:script xmlns:x="http://www.w3.org/2000/svg">`
 * is a script element exactly like `<script>`, so every element and attribute
 * pattern below admits one.
 */
const NS = String.raw`(?:[\w.-]+:)?`;

/** Elements that can run script or embed documents, plus animation elements that can set attributes */
const DANGEROUS_NAMES = String.raw`script|foreignObject|iframe|embed|object|set|animate|animateTransform`;

/** The inside of a tag, where a `>` within a quoted attribute value does not end it */
const TAG_BODY = String.raw`(?:"[^"]*"|'[^']*'|[^>"'])*`;

/**
 * Dangerous elements with their content (`<script>…</script>`) or self-closed
 * (`<script href="…"/>`). Case-insensitive, and the backreference closes the
 * same element name.
 */
const DANGEROUS_ELEMENTS = new RegExp(
	String.raw`<${NS}(${DANGEROUS_NAMES})(?=[\s/>])(?:${TAG_BODY}\/>|[\s\S]*?<\/${NS}\1\s*>)`,
	'gi',
);

/**
 * `<meta>` tags (`http-equiv="refresh"` navigates), start and end, under any
 * prefix. Removed tag by tag because the HTML form is never closed.
 */
const META_TAGS = new RegExp(String.raw`<\/?${NS}meta(?=[\s/>])${TAG_BODY}>`, 'gi');

/** Comments carry nothing an image needs, and hide markup from the checks below */
const COMMENTS = /<!--[\s\S]*?-->/g;

/**
 * Event handler attributes, any prefix and any quoting. `xmlns:on…` is a
 * namespace declaration, never a handler, so it is left alone.
 */
const EVENT_HANDLERS = new RegExp(
	String.raw`\s+(?!xmlns:)${NS}on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)`,
	'gi',
);

/**
 * Attributes whose name contains a character reference (`&#111;nload=…`).
 * No parser decodes entities in attribute names, but a name that decodes to
 * `on…` is removed anyway rather than left for a later consumer to decode.
 */
const ENTITY_NAMED_ATTRS =
	/\s+([^\s=<>"'&]*&[^\s=<>"']*)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/g;

/**
 * javascript: and data:text/html URLs — no `g` flag to avoid .test()
 * statefulness. The alternation groups the colon with each branch: the old
 * shape put one trailing `:` after the whole group, so `data:text/html,<…>`
 * (comma, the form data URLs actually take) never matched.
 */
const DANGEROUS_URLS = /(?:javascript\s*:|data\s*:\s*text\/html)/i;

/**
 * Every href/xlink:href, whatever the quoting (double, single, or none).
 * Matched broadly and then *allowlisted* in code — a blocklist of URL shapes
 * is how `//protocol-relative` and unquoted values slipped through.
 */
const HREF_ATTRS = new RegExp(
	String.raw`\s+(${NS}href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>'"]+))`,
	'gi',
);

/** <use> elements with any href (internal #id uses are re-admitted in code) */
const USE_ELEMENTS = new RegExp(String.raw`<${NS}use(?=[\s/>])[^>]*\/?>`, 'gi');

/** style="…" attributes, any quoting */
const STYLE_ATTRS = /\s+style\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>'"]+))/gi;

/** <style> blocks — CSS inside an SVG can fetch (url(), @import) */
const STYLE_BLOCKS = new RegExp(
	String.raw`(<${NS}style(?=[\s>])[^>]*>)([\s\S]*?)(<\/${NS}style\s*>)`,
	'gi',
);

/** A CSS url(...) token, quoted or bare */
const CSS_URLS = /url\s*\(\s*(?:"([^")]*)"|'([^')]*)'|([^)'"]*))\s*\)/gi;

/** @import fetches whatever follows it — there is no internal form to keep */
const CSS_IMPORTS = /@import\b[^;]*;?/gi;

/** Decode HTML/XML numeric and named entities to detect obfuscated URLs */
function decodeEntities(str: string): string {
	return str
		.replace(/&#x([0-9a-fA-F]+);?/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
		.replace(/&#(\d+);?/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'");
}

/**
 * Whether a reference value may stay: fragment references (`#id`) and inline
 * raster data (`data:image/…`) are the two shapes with no network in them.
 * Everything else — http(s), protocol-relative `//`, other schemes, relative
 * paths (which resolve against the *serving* origin) — is removed.
 */
function keepableReference(value: string): boolean {
	const trimmed = value.trim();
	return trimmed.startsWith('#') || /^data:image\//i.test(trimmed);
}

/** Neutralize external fetches inside a CSS payload (style attr or block). */
function sanitizeCss(css: string): string {
	return css.replace(CSS_IMPORTS, '').replace(CSS_URLS, (match, dq, sq, bare) => {
		const target = (dq ?? sq ?? bare ?? '') as string;
		return keepableReference(target) ? match : 'none';
	});
}

/**
 * A DTD that declares entities. Internal entities expand into markup *after*
 * this sanitizer has run (`&x;` → `<script>…`), so any entity declaration or
 * internal subset is refused rather than cleaned.
 */
const DTD_DECLARATIONS = /<!ENTITY\b|<!DOCTYPE\b(?:"[^"]*"|'[^']*'|[^>"'[])*\[/i;

/** A DOCTYPE with no internal subset — inert apart from an external DTD fetch, so dropped */
const PLAIN_DOCTYPE = /<!DOCTYPE\b(?:"[^"]*"|'[^']*'|[^>"'[])*>/gi;

/**
 * Verification patterns, deliberately looser than the removal patterns: an
 * attribute counts after a quote or `/` as well as whitespace, because HTML
 * parsers read `<svg/onload=…>` and `a="1"onload=…` as attributes.
 */
const VERIFY_DANGEROUS_ELEMENT = new RegExp(
	String.raw`<${NS}(?:${DANGEROUS_NAMES}|meta)(?=[\s/>])`,
	'i',
);
const VERIFY_EVENT_HANDLER = new RegExp(String.raw`[\s/"'](?!xmlns:)${NS}on\w+\s*=`, 'i');
const VERIFY_HREF_ATTRS = new RegExp(
	String.raw`[\s/"'](${NS}href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>'"]+))`,
	'gi',
);

/**
 * Removal can reassemble markup from the pieces around what it removed
 * (`<scr<script>x</script>ipt>` → `<script>`), so the pipeline runs until
 * its output stops changing. Nesting deeper than this is refused.
 */
const MAX_PASSES = 10;

function maliciousSvg(message: string, details: string) {
	return Object.assign(new Error(message), { code: 'SVG_MALICIOUS', details });
}

function hasDangerousUrl(svg: string) {
	return DANGEROUS_URLS.test(svg) || DANGEROUS_URLS.test(decodeEntities(svg));
}

/**
 * Sanitize SVG content by removing dangerous elements and attributes.
 * Throws SVG_MALICIOUS for javascript: or data:text/html content, entity
 * declarations, and anything dangerous still present after removal.
 */
export function sanitizeSvg(svgString: string): string {
	// Check for dangerous URLs in both raw and entity-decoded forms
	if (hasDangerousUrl(svgString)) {
		throw maliciousSvg(
			'SVG contains dangerous JavaScript or data URLs',
			'Contains javascript: or data:text/html URLs',
		);
	}
	if (DTD_DECLARATIONS.test(svgString)) {
		throw maliciousSvg(
			'SVG declares DTD entities',
			'Contains <!ENTITY or an internal DTD subset',
		);
	}

	let sanitized = svgString;
	for (let pass = 0; ; pass++) {
		if (pass === MAX_PASSES) {
			throw maliciousSvg('SVG could not be sanitized', 'Removal did not converge');
		}
		const next = removeDangerous(sanitized);
		if (next === sanitized) break;
		sanitized = next;
	}

	verifySanitized(sanitized);
	return sanitized;
}

/**
 * A data: URL payload that can be left out of verification: no `<`, `>`,
 * quotes, `&` or `:`, so it can hold no markup, entity or URL scheme, only
 * text that a parser reads as part of the attribute value. The media type
 * before the comma stays in, so `data:text/html` is still caught.
 */
const DATA_URL_VALUE = /^(\s*data:[^,]*,)[\w+/=%.~\s-]*$/i;

/**
 * The SVG as verification reads it: the payload of every quoted data:
 * attribute value is dropped, so base64 such as `AAAA/onAbCd==` is not taken
 * for an event handler. Tags are read the way the HTML tokenizer reads them,
 * so a value is only treated as quoted where a browser would also see a quoted
 * value; anywhere else the text is kept and checked.
 */
function markupForVerification(svg: string): string {
	let out = '';
	let i = 0;
	const length = svg.length;
	// The tokenizer's whitespace, not \s: a no-break space is a name character to it
	const isSpace = (char: string) => /[\t\n\f\r ]/.test(char);
	while (i < length) {
		const tag_start =
			svg[i] === '<' && /[A-Za-z]/.test(svg[svg[i + 1] === '/' ? i + 2 : i + 1] ?? '');
		if (!tag_start) {
			out += svg[i++];
			continue;
		}
		// Tag name
		let j = svg[i + 1] === '/' ? i + 2 : i + 1;
		while (j < length && !isSpace(svg[j]) && svg[j] !== '/' && svg[j] !== '>') j++;
		out += svg.slice(i, j);
		i = j;
		// Attributes, until the tag ends
		let state = 'before_name' as
			| 'before_name'
			| 'name'
			| 'after_name'
			| 'before_value'
			| 'after_value';
		while (i < length) {
			const char = svg[i];
			if (state === 'before_value' && (char === '"' || char === "'")) {
				const end = svg.indexOf(char, i + 1);
				if (end === -1) {
					out += svg.slice(i);
					return out;
				}
				const value = svg.slice(i + 1, end);
				const data_url = DATA_URL_VALUE.exec(value);
				out += char + (data_url ? data_url[1] : value) + char;
				i = end + 1;
				state = 'after_value';
				continue;
			}
			if (state === 'before_value' && !isSpace(char) && char !== '>') {
				// Unquoted value: runs to whitespace or `>`
				while (i < length && !isSpace(svg[i]) && svg[i] !== '>') out += svg[i++];
				state = 'before_name';
				continue;
			}
			out += char;
			i++;
			if (char === '>') break;
			if (state === 'before_value') continue;
			if (isSpace(char)) {
				state = state === 'name' || state === 'after_name' ? 'after_name' : 'before_name';
			} else if (char === '/') {
				state = 'before_name';
			} else if (char === '=' && (state === 'name' || state === 'after_name')) {
				state = 'before_value';
			} else {
				// A `=` with no name before it starts a name, as in the tokenizer
				state = 'name';
			}
		}
	}
	return out;
}

/** Throws SVG_MALICIOUS if anything the removal pass targets is still present. */
function verifySanitized(sanitized: string) {
	const svg = markupForVerification(sanitized);
	if (hasDangerousUrl(svg)) {
		throw maliciousSvg(
			'SVG contains dangerous JavaScript or data URLs',
			'Contains javascript: or data:text/html URLs',
		);
	}
	if (DTD_DECLARATIONS.test(svg)) {
		throw maliciousSvg(
			'SVG declares DTD entities',
			'Contains <!ENTITY or an internal DTD subset',
		);
	}
	if (VERIFY_DANGEROUS_ELEMENT.test(svg)) {
		throw maliciousSvg(
			'SVG contains a dangerous element',
			'Dangerous element survived removal',
		);
	}
	if (VERIFY_EVENT_HANDLER.test(svg)) {
		throw maliciousSvg('SVG contains an event handler', 'Event handler survived removal');
	}
	for (const [, , dq, sq, bare] of svg.matchAll(VERIFY_HREF_ATTRS)) {
		if (!keepableReference(dq ?? sq ?? bare ?? '')) {
			throw maliciousSvg('SVG contains an external reference', 'href survived removal');
		}
	}
}

/** One pass of every removal step. */
function removeDangerous(svg: string): string {
	// Comments first, so nothing below matches across a comment boundary
	let sanitized = svg.replace(COMMENTS, '');
	sanitized = sanitized.replace(PLAIN_DOCTYPE, '');
	sanitized = sanitized.replace(META_TAGS, '');

	// Remove dangerous elements (script, foreignObject, iframe, embed, object, animation)
	sanitized = sanitized.replace(DANGEROUS_ELEMENTS, '');

	// Remove <use> elements unless every href they carry is a #fragment —
	// matched per element rather than by URL shape, so unquoted and
	// protocol-relative references cannot slip past the pattern.
	sanitized = sanitized.replace(USE_ELEMENTS, (element) => {
		let keep = true;
		element.replace(HREF_ATTRS, (match, _name, dq, sq, bare) => {
			const target = ((dq ?? sq ?? bare ?? '') as string).trim();
			if (!target.startsWith('#')) keep = false;
			return match;
		});
		return keep ? element : '';
	});

	// Remove event handler attributes, including names spelled with entities
	sanitized = sanitized.replace(EVENT_HANDLERS, '');
	sanitized = sanitized.replace(ENTITY_NAMED_ATTRS, (match, name: string) =>
		/^(?!xmlns:)(?:[\w.-]+:)?on/i.test(decodeEntities(name)) ? '' : match,
	);

	// Remove hrefs that are not #fragments or inline data:image payloads —
	// allowlist, not blocklist: quoted https was being caught while `//evil`
	// and unquoted values sailed through.
	sanitized = sanitized.replace(HREF_ATTRS, (match, _name, dq, sq, bare) => {
		const target = (dq ?? sq ?? bare ?? '') as string;
		return keepableReference(target) ? match : '';
	});

	// CSS can fetch too: url() in style attributes and <style> blocks, and
	// @import in blocks. External targets become `none`; #fragments stay.
	sanitized = sanitized.replace(STYLE_ATTRS, (match, dq, sq, bare) => {
		const css = (dq ?? sq ?? bare ?? '') as string;
		const clean = sanitizeCss(css);
		if (clean === css) return match;
		const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '"';
		return ` style=${quote}${clean}${quote}`;
	});
	sanitized = sanitized.replace(
		STYLE_BLOCKS,
		(_match, open, css, close) => `${open}${sanitizeCss(css as string)}${close}`,
	);

	return sanitized;
}
