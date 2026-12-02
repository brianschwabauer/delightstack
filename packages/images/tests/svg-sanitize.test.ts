/**
 * The SVG sanitizer's reference rules, hole by hole.
 *
 * The consumer's sandboxed CSP is the load-bearing defence when a sanitized
 * SVG is served; these tests hold the belt to its own claim — every *findable*
 * external reference is removed, whatever the quoting or the URL shape.
 */
import { describe, it, expect } from 'vitest';
import { sanitizeSvg } from '../container/src/svg-sanitize';

const wrap = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;

describe('sanitizeSvg — hostile content throws', () => {
	it('throws on javascript: URLs, raw and entity-obfuscated', () => {
		expect(() => sanitizeSvg(wrap('<a href="javascript:alert(1)">x</a>'))).toThrowError(
			/dangerous/i,
		);
		expect(() =>
			sanitizeSvg(wrap('<a href="java&#x73;cript:alert(1)">x</a>')),
		).toThrowError(/dangerous/i);
	});

	it('throws on data:text/html', () => {
		expect(() =>
			sanitizeSvg(wrap('<a href="data:text/html,<script>x</script>">x</a>')),
		).toThrowError(/dangerous/i);
	});
});

describe('sanitizeSvg — elements and handlers', () => {
	it('removes script blocks and event handlers', () => {
		const out = sanitizeSvg(
			wrap('<script>fetch("x")</script><rect onclick="p()" onload=p width="4"/>'),
		);
		expect(out).not.toContain('script');
		expect(out).not.toContain('onclick');
		expect(out).not.toContain('onload');
		expect(out).toContain('<rect');
	});
});

describe('sanitizeSvg — href allowlist (the shapes the blocklist missed)', () => {
	it('removes protocol-relative hrefs', () => {
		const out = sanitizeSvg(wrap('<image href="//evil.example/x.png"/>'));
		expect(out).not.toContain('evil.example');
		expect(out).not.toContain('href');
	});

	it('removes unquoted hrefs', () => {
		const out = sanitizeSvg(wrap('<image href=https://evil.example/x.png />'));
		expect(out).not.toContain('evil.example');
	});

	it('removes quoted http/https and other schemes, either quote style', () => {
		const out = sanitizeSvg(
			wrap(
				`<image href="https://evil.example/a"/><image xlink:href='http://evil.example/b'/><image href="ftp://evil.example/c"/>`,
			),
		);
		expect(out).not.toContain('evil.example');
	});

	it('removes relative-path hrefs (they resolve against the serving origin)', () => {
		const out = sanitizeSvg(wrap('<image href="../secrets.svg"/>'));
		expect(out).not.toContain('secrets');
	});

	it('keeps #fragment references and inline data:image payloads', () => {
		const out = sanitizeSvg(
			wrap('<use href="#glyph"/><image href="data:image/png;base64,iVBORw0KGgo="/>'),
		);
		expect(out).toContain('href="#glyph"');
		expect(out).toContain('data:image/png');
	});
});

describe('sanitizeSvg — <use>', () => {
	it('removes a <use> whose href is external, however it is quoted', () => {
		expect(sanitizeSvg(wrap('<use href="//evil.example/defs.svg#x"/>'))).not.toContain(
			'<use',
		);
		expect(sanitizeSvg(wrap('<use href=//evil.example/defs.svg#x />'))).not.toContain(
			'<use',
		);
		expect(
			sanitizeSvg(wrap(`<use xlink:href='https://evil.example/d.svg#x'/>`)),
		).not.toContain('<use');
	});

	it('keeps an internal <use>', () => {
		expect(sanitizeSvg(wrap('<defs><g id="x"/></defs><use href="#x"/>'))).toContain(
			'<use',
		);
	});
});

describe('sanitizeSvg — CSS fetches', () => {
	it('neutralizes url() in style attributes, keeping #fragment targets', () => {
		const out = sanitizeSvg(
			wrap(
				`<rect style="fill:url(#grad);filter:url('https://evil.example/f.svg#f')" width="4"/>`,
			),
		);
		expect(out).toContain('url(#grad)');
		expect(out).not.toContain('evil.example');
		expect(out).toContain('none');
	});

	it('neutralizes url() and @import inside <style> blocks', () => {
		const out = sanitizeSvg(
			wrap(
				`<style>@import "https://evil.example/x.css"; .a{background:url(//evil.example/b.png)} .b{fill:url(#ok)}</style>`,
			),
		);
		expect(out).not.toContain('evil.example');
		expect(out).not.toContain('@import');
		expect(out).toContain('url(#ok)');
	});

	it('handles unquoted style attributes', () => {
		const out = sanitizeSvg(wrap('<rect style=fill:url(//evil.example/p) width="4"/>'));
		expect(out).not.toContain('evil.example');
	});
});

describe('sanitizeSvg — namespace prefixes, case, and entity-spelled names', () => {
	it('removes a script element under a namespace prefix', () => {
		const out = sanitizeSvg(
			wrap(
				'<x:script xmlns:x="http://www.w3.org/2000/svg">alert(document.cookie)</x:script><rect width="4"/>',
			),
		);
		expect(out).not.toMatch(/script/i);
		expect(out).not.toContain('alert');
		expect(out).toContain('<rect');
	});

	it('removes prefixed foreignObject, iframe, object and embed', () => {
		const out = sanitizeSvg(
			wrap(
				'<s:foreignObject xmlns:s="http://www.w3.org/2000/svg"><p>x</p></s:foreignObject>' +
					'<h:iframe xmlns:h="http://www.w3.org/1999/xhtml" src="#x"></h:iframe>' +
					'<h:object data="#x"></h:object><h:embed src="#x"/>',
			),
		);
		expect(out).not.toMatch(/foreignObject|iframe|object|embed/i);
	});

	it('removes self-closed script elements', () => {
		const out = sanitizeSvg(
			wrap('<script href="#payload"/><x:script xlink:href="#p" />'),
		);
		expect(out).not.toMatch(/script/i);
	});

	it('matches element names in any case', () => {
		const out = sanitizeSvg(
			wrap(
				'<ScRiPt>alert(1)</sCrIpT><X:SCRIPT>alert(2)</X:SCRIPT><FOREIGNOBJECT>y</FOREIGNOBJECT>',
			),
		);
		expect(out).not.toMatch(/script|alert|foreignobject/i);
	});

	it('removes event handlers under a namespace prefix and in any case', () => {
		const out = sanitizeSvg(
			wrap(
				`<rect x:onload="a()" ONCLICK='b()' OnMouseOver=c() svg:onfocus="d()" width="4"/>`,
			),
		);
		expect(out).not.toMatch(/\son\w+\s*=/i);
		expect(out).not.toMatch(/:on\w+\s*=/i);
		expect(out).toContain('width="4"');
	});

	it('removes attributes whose names spell on… with character references', () => {
		const out = sanitizeSvg(
			wrap(
				`<rect &#111;nload="a()" o&#x6E;click='b()' &#x6f;&#110;focus=c() width="4"/>`,
			),
		);
		expect(out).not.toContain('a()');
		expect(out).not.toContain('b()');
		expect(out).not.toContain('c()');
		expect(out).toContain('width="4"');
	});

	it('keeps entity-spelled attribute names that are not handlers', () => {
		const out = sanitizeSvg(wrap('<rect d&#97;ta-x="1" width="4"/>'));
		expect(out).toContain('d&#97;ta-x="1"');
	});

	it('removes external hrefs under any namespace prefix, including on <use>', () => {
		const out = sanitizeSvg(
			wrap(
				'<image l:href="https://evil.example/a.png"/>' +
					'<x:use xmlns:x="http://www.w3.org/2000/svg" href="https://evil.example/d.svg#x"/>' +
					'<use l:href="//evil.example/e.svg#y"/>',
			),
		);
		expect(out).not.toContain('evil.example');
		expect(out).not.toMatch(/<\w*:?use/);
	});

	it('neutralizes CSS fetches in a prefixed <style> block', () => {
		const out = sanitizeSvg(
			wrap(
				'<s:style>@import "https://evil.example/x.css"; .a{fill:url(//evil.example/p)}</s:style>',
			),
		);
		expect(out).not.toContain('evil.example');
	});
});

/** A sanitized result must be clean; an SVG_MALICIOUS throw is the other acceptable outcome. */
function cleanOrRefused(input: string): string | null {
	try {
		return sanitizeSvg(input);
	} catch (error) {
		expect((error as { code?: string }).code).toBe('SVG_MALICIOUS');
		return null;
	}
}

describe('sanitizeSvg — removal that reassembles markup', () => {
	it('does not rebuild a script element from fragments around a removed script', () => {
		const out = cleanOrRefused(
			'<svg xmlns="http://www.w3.org/2000/svg"><scr<script>x</script>ipt>alert(1)</scr<script>x</script>ipt></svg>',
		);
		if (out !== null) {
			expect(out).not.toMatch(/<\s*script/i);
			expect(out).not.toContain('alert(1)');
		}
	});

	it('does not rebuild a script element from fragments around a removed <use>', () => {
		const out = cleanOrRefused(
			'<svg xmlns="http://www.w3.org/2000/svg"><scr<use href="//x"/>ipt>alert(1)</scr<use href="//x"/>ipt></svg>',
		);
		if (out !== null) {
			expect(out).not.toMatch(/<\s*script/i);
			expect(out).not.toContain('alert(1)');
		}
	});

	it('does not rebuild a handler from fragments around a removed href', () => {
		const out = cleanOrRefused(
			'<svg xmlns="http://www.w3.org/2000/svg" o href="http://x"nload="alert(1)">',
		);
		if (out !== null) {
			expect(out).not.toMatch(/on\w+\s*=/i);
			expect(out).not.toContain('alert(1)');
		}
	});

	it('refuses nesting deeper than the pass limit', () => {
		let payload = '<script>alert(1)</script>';
		for (let i = 0; i < 12; i++)
			payload = payload.replace('<script>', '<scr<script>x</script>ipt>');
		expect(() => sanitizeSvg(wrap(payload))).toThrowError(
			expect.objectContaining({ code: 'SVG_MALICIOUS' }),
		);
	});

	it('refuses what removal cannot reach: unterminated scripts and handlers after / or a quote', () => {
		for (const input of [
			wrap('<script>alert(1)'),
			'<svg xmlns="http://www.w3.org/2000/svg"/onload=alert(1)></svg>',
			wrap('<rect width="4"onload="alert(1)"/>'),
		]) {
			expect(() => sanitizeSvg(input)).toThrowError(
				expect.objectContaining({ code: 'SVG_MALICIOUS' }),
			);
		}
	});
});

describe('sanitizeSvg — DTDs', () => {
	it('refuses internal entity declarations', () => {
		expect(() =>
			sanitizeSvg(
				`<!DOCTYPE svg [<!ENTITY x "&#60;script xmlns='http://www.w3.org/2000/svg'&#62;alert(1)&#60;/script&#62;">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>`,
			),
		).toThrowError(expect.objectContaining({ code: 'SVG_MALICIOUS' }));
		expect(() => sanitizeSvg(`<!DOCTYPE svg []>${wrap('')}`)).toThrowError(
			expect.objectContaining({ code: 'SVG_MALICIOUS' }),
		);
	});

	it('removes a plain DOCTYPE with no internal subset', () => {
		const out = sanitizeSvg(
			`<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">${wrap('<rect width="4"/>')}`,
		);
		expect(out).not.toContain('DOCTYPE');
		expect(out).toBe(wrap('<rect width="4"/>'));
	});
});

describe('sanitizeSvg — namespace declarations', () => {
	it('keeps an xmlns declaration whose prefix starts with "on"', () => {
		const input =
			'<svg xmlns="http://www.w3.org/2000/svg" xmlns:onto="urn:x"><onto:a/></svg>';
		expect(sanitizeSvg(input)).toBe(input);
	});
});

describe('sanitizeSvg — verification reads markup, not payloads', () => {
	it('keeps an embedded raster whose base64 contains /on…=, payload intact', () => {
		const input = wrap('<image href="data:image/png;base64,AAAA/onAbCd==" width="4"/>');
		expect(sanitizeSvg(input)).toBe(input);
	});

	it('does not end a tag at a > inside a quoted value', () => {
		expect(sanitizeSvg(wrap('<rect title="1>2" width="4"/>'))).toBe(
			wrap('<rect title="1>2" width="4"/>'),
		);
		// animate is removed as always, rather than the whole SVG refused
		expect(sanitizeSvg(wrap('<animate values="1>2"/><rect width="4"/>'))).toBe(
			wrap('<rect width="4"/>'),
		);
	});

	it('removes comments, including one that holds a <script>', () => {
		expect(sanitizeSvg(wrap('<!-- <script> --><rect width="4"/>'))).toBe(
			wrap('<rect width="4"/>'),
		);
	});

	it('removes meta elements under any prefix', () => {
		const out = sanitizeSvg(
			wrap(
				'<h:meta http-equiv="refresh" content="0;url=https://evil.example"><meta http-equiv="refresh" content="0"/><metadata><rect width="4"/></metadata>',
			),
		);
		expect(out).not.toMatch(/<\w*:?meta\b/i);
		expect(out).not.toContain('evil.example');
		expect(out).toContain('<metadata>');
	});

	it('still refuses or neutralises handlers placed around data: values and quoted >', () => {
		// A handler right after a data: value, with no space or after a `/`
		for (const input of [
			wrap('<image href="data:image/png;base64,AAAA"onload="alert(1)"/>'),
			wrap('<image href="data:image/png;base64,AAAA"/onload="alert(1)"/>'),
			// A quote that closes a value, then a data: value the tokenizer would not see as one
			wrap('<rect a="x="data:image/png;base64,/onload=location=name">'),
			wrap('<rect ="data:image/png;base64,/onload=location=name">'),
			// A data: "value" in text, with real markup after it
			wrap('<text>x="data:image/png,</text><svg/onload=alert(1)>"</text>'),
			// A handler hidden after a > in a preceding quoted value
			wrap('<rect title="a>"onload="alert(1)" width="4"/>'),
		]) {
			expect(() => sanitizeSvg(input)).toThrowError(
				expect.objectContaining({ code: 'SVG_MALICIOUS' }),
			);
		}
		const out = sanitizeSvg(wrap('<rect title="a>" onload="alert(1)" width="4"/>'));
		expect(out).not.toContain('onload');
		expect(out).not.toContain('alert');
	});

	it('still refuses data:text/html, whatever its payload', () => {
		for (const input of [
			wrap('<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>'),
			wrap('<image href="data:text/html,AAAA"/>'),
		]) {
			expect(() => sanitizeSvg(input)).toThrowError(
				expect.objectContaining({ code: 'SVG_MALICIOUS' }),
			);
		}
	});

	it('still strips handlers inside an svg+xml data: value', () => {
		const out = sanitizeSvg(
			wrap('<image href="data:image/svg+xml,<svg onload=alert(1)>"/>'),
		);
		expect(out).not.toContain('onload');
	});
});
