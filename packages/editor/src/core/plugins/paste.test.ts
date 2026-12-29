import { describe, expect, it } from 'vitest';
import { cleanPastedHTML } from './paste-html.js';
import { DOMParser as PMDOMParser, Slice } from 'prosemirror-model';
import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { buildSchema } from '../../schema/index.js';
import { Editor, type EditorOptions } from '../editor.svelte.js';
import { defaultBlocks } from '../../blocks/index.js';
import type { JSONContent } from '../../types/index.js';

function parseHTML(html: string) {
	const schema = buildSchema();
	const div = document.createElement('div');
	div.innerHTML = cleanPastedHTML(html);
	return PMDOMParser.fromSchema(schema).parse(div).toJSON() as {
		content?: { type: string; content?: unknown[] }[];
	};
}

describe('cleanPastedHTML', () => {
	it('unwraps the Google Docs internal-guid bold wrapper', () => {
		const html =
			'<b style="font-weight:normal;" id="docs-internal-guid-abc-123"><p>Hello <span style="font-weight:700">bold</span></p></b>';
		const doc = parseHTML(html);
		expect(doc.content?.[0].type).toBe('paragraph');
		const text = doc.content?.[0].content as {
			text: string;
			marks?: { type: string }[];
		}[];
		expect(text?.[0].text).toBe('Hello ');
		expect(text?.[0].marks).toBeUndefined();
		expect(text?.[1].marks?.[0].type).toBe('bold');
	});

	it('strips Word conditional comments, o:p tags, and mso classes', () => {
		const html =
			'<!--[if gte mso 9]><xml>junk</xml><![endif]--><p class="MsoNormal">Word text<o:p></o:p></p><style>p{}</style>';
		const scrubbed = cleanPastedHTML(html);
		expect(scrubbed).not.toContain('mso');
		expect(scrubbed).not.toContain('o:p');
		expect(scrubbed).not.toContain('<style>');
		const doc = parseHTML(html);
		expect(doc.content?.[0].type).toBe('paragraph');
	});

	it('keeps semantic structure from web pastes', () => {
		const doc = parseHTML(
			'<h2>Title</h2><ul><li><p>item</p></li></ul><pre><code class="language-js">x</code></pre>',
		);
		expect(doc.content?.map((node) => node.type)).toEqual([
			'heading',
			'bullet_list',
			'code_block',
		]);
	});

	it('parses inline styles into marks', () => {
		const doc = parseHTML(
			'<p><span style="font-style:italic">it</span><span style="text-decoration:underline">un</span><span style="text-decoration:line-through">st</span></p>',
		);
		const text = doc.content?.[0].content as {
			text: string;
			marks?: { type: string }[];
		}[];
		expect(text?.[0].marks?.[0].type).toBe('italic');
		expect(text?.[1].marks?.[0].type).toBe('underline');
		expect(text?.[2].marks?.[0].type).toBe('strike');
	});
});

function parseWith(html: string, schema = buildSchema()): JSONContent {
	const div = document.createElement('div');
	div.innerHTML = html;
	return PMDOMParser.fromSchema(schema).parse(div).toJSON() as JSONContent;
}

function linkHrefs(node: JSONContent): string[] {
	const own = (node.marks ?? [])
		.filter((mark) => mark.type === 'link')
		.map((mark) => String(mark.attrs?.href));
	return [...own, ...(node.content ?? []).flatMap(linkHrefs)];
}

function mount(options: EditorOptions): { editor: Editor; view: EditorView } {
	const editor = new Editor(options);
	const el = document.createElement('div');
	document.body.appendChild(el);
	editor.mount(el);
	return { editor, view: editor.view! };
}

function pasteText(view: EditorView, text: string): boolean {
	const event = {
		clipboardData: {
			types: ['text/plain'],
			getData: (type: string) => (type === 'text/plain' ? text : ''),
		},
	} as unknown as ClipboardEvent;
	return view.someProp('handlePaste', (f) => f(view, event, Slice.empty)) ?? false;
}

describe('link and media URL checks on the way in', () => {
	it('does not apply a link mark for an unsafe href in pasted HTML', () => {
		const doc = parseWith(
			'<p><a href="javascript:alert(1)">bad</a> <a href=" java\tscript:x">tricky</a> <a href="https://x.co">good</a></p>',
		);
		expect(linkHrefs(doc)).toEqual(['https://x.co']);
		// The text of the refused links is kept
		expect(JSON.stringify(doc)).toContain('bad');
		expect(JSON.stringify(doc)).toContain('tricky');
	});

	it('drops pasted media, files and embeds with unsafe sources', () => {
		const schema = buildSchema(defaultBlocks());
		const types = (html: string) =>
			(parseWith(html, schema).content ?? []).map((node) => node.type);
		expect(types('<img src="javascript:alert(1)">')).not.toContain('image');
		expect(types('<img src="data:text/html,x">')).not.toContain('image');
		expect(types('<img src="https://x.co/a.png">')).toContain('image');
		expect(types('<video src="javascript:x"></video>')).not.toContain('video');
		expect(types('<audio src="vbscript:x"></audio>')).not.toContain('audio');
		expect(types('<a data-file href="javascript:x">f</a>')).not.toContain('file');
		expect(types('<iframe src="javascript:x"></iframe>')).not.toContain('embed');
		expect(types('<iframe src="http://x.co/v"></iframe>')).not.toContain('embed');
		expect(types('<iframe src="https://x.co/v"></iframe>')).toContain('embed');
	});

	it('runs link.validate on a pasted URL and on links inside pasted markdown', () => {
		const { editor, view } = mount({
			content: { type: 'doc', content: [{ type: 'paragraph' }] },
			link: { validate: (href) => (href.includes('blocked') ? null : href) },
		});
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
		// Refused: pastes as plain text, no link
		expect(pasteText(view, 'https://blocked.example/a')).toBe(false);

		expect(
			pasteText(view, '- [ok](https://x.co) and [no](https://blocked.example)'),
		).toBe(true);
		expect(linkHrefs(editor.getJSON())).toEqual(['https://x.co']);
		editor.destroy();
	});

	it('keeps an unsafe markdown link as plain text', () => {
		const { editor, view } = mount({
			content: { type: 'doc', content: [{ type: 'paragraph' }] },
		});
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
		expect(pasteText(view, '- [click](javascript:alert(1))')).toBe(true);
		expect(linkHrefs(editor.getJSON())).toEqual([]);
		expect(editor.getText()).toContain('click');
		editor.destroy();
	});
});

describe('pasted JSON the schema rejects', () => {
	it('declines a markdown parse whose structure the schema does not allow', () => {
		const { editor, view } = mount({
			content: { type: 'doc', content: [{ type: 'paragraph' }] },
			markdown: {
				// Every type is known, but a heading may not hold a paragraph
				parse: () => ({
					type: 'heading',
					attrs: { level: 2 },
					content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }],
				}),
			},
		});
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
		const before = view.state.doc;
		expect(pasteText(view, '# x')).toBe(false);
		expect(view.state.doc.eq(before)).toBe(true);
		editor.destroy();
	});

	it('still pastes a markdown parse the schema allows', () => {
		const { editor, view } = mount({
			content: { type: 'doc', content: [{ type: 'paragraph' }] },
			markdown: {
				parse: () => ({
					type: 'heading',
					attrs: { level: 2 },
					content: [{ type: 'text', text: 'x' }],
				}),
			},
		});
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
		expect(pasteText(view, '# x')).toBe(true);
		expect(editor.getJSON().content?.[0].type).toBe('heading');
		editor.destroy();
	});
});
