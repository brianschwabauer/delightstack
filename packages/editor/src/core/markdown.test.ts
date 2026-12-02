import { describe, expect, it } from 'vitest';
import { looksLikeMarkdown, parseInline, parseMarkdown } from './markdown.js';
import { buildSchema } from '../schema/index.js';
import { Node as PMNode } from 'prosemirror-model';

describe('looksLikeMarkdown', () => {
	it('detects markdown-ish text', () => {
		expect(looksLikeMarkdown('# Title')).toBe(true);
		expect(looksLikeMarkdown('- a list item')).toBe(true);
		expect(looksLikeMarkdown('some **bold** text')).toBe(true);
		expect(looksLikeMarkdown('a [link](https://x.co)')).toBe(true);
		expect(looksLikeMarkdown('plain sentence here.')).toBe(false);
	});
});

describe('parseMarkdown', () => {
	it('parses headings, paragraphs, and rules', () => {
		const blocks = parseMarkdown('## Hello\n\nWorld paragraph\n\n---');
		expect(blocks.map((block) => block.type)).toEqual([
			'heading',
			'paragraph',
			'horizontal_rule',
		]);
		// `##` maps to document level 3: markdown hashes are user-facing
		// heading numbers, and document levels start at 2 (h1 = page title)
		expect(blocks[0].attrs?.level).toBe(3);
	});

	it('parses lists including todos and ordered starts', () => {
		const blocks = parseMarkdown(
			'- one\n- two\n\n3. three\n4. four\n\n- [x] done\n- [ ] open',
		);
		expect(blocks.map((block) => block.type)).toEqual([
			'bullet_list',
			'ordered_list',
			'todo_list',
		]);
		expect(blocks[1].attrs?.start).toBe(3);
		expect(blocks[2].content?.[0].attrs?.checked).toBe(true);
		expect(blocks[2].content?.[1].attrs?.checked).toBe(false);
	});

	it('parses fenced code and quotes', () => {
		const blocks = parseMarkdown(
			'```ts\nconst x = 1;\nconst y = 2;\n```\n\n> quoted\n> lines',
		);
		expect(blocks[0].type).toBe('code_block');
		expect(blocks[0].attrs?.language).toBe('ts');
		expect(blocks[0].content?.[0].text).toBe('const x = 1;\nconst y = 2;');
		expect(blocks[1].type).toBe('blockquote');
		expect(blocks[1].content?.[0].type).toBe('paragraph');
	});

	it('parses inline marks and links, including nesting', () => {
		const inline = parseInline('a **bold _both_** and [link](https://x.co) and `code`');
		expect(inline).toBeDefined();
		const bold = inline!.find((node) => node.marks?.some((mark) => mark.type === 'bold'));
		expect(bold).toBeDefined();
		const both = inline!.find((node) => node.text === 'both');
		expect(both?.marks?.map((mark) => mark.type).sort()).toEqual(['bold', 'italic']);
		const link = inline!.find((node) => node.marks?.some((mark) => mark.type === 'link'));
		expect(link?.text).toBe('link');
		const code = inline!.find((node) => node.marks?.some((mark) => mark.type === 'code'));
		expect(code?.text).toBe('code');
	});

	it('leaves underscores inside words alone', () => {
		const inline = parseInline(
			'call snake_case_words and snake__case__name, _real_ emphasis',
		);
		const italic = inline!.filter((node) =>
			node.marks?.some((mark) => mark.type === 'italic'),
		);
		expect(italic.map((node) => node.text)).toEqual(['real']);
		expect(inline!.some((node) => node.marks?.some((mark) => mark.type === 'bold'))).toBe(
			false,
		);
		expect(inline!.map((node) => node.text).join('')).toBe(
			'call snake_case_words and snake__case__name, real emphasis',
		);
		const bold = parseInline('__strong__ word');
		expect(bold?.[0].marks?.map((mark) => mark.type)).toEqual(['bold']);
	});

	it('gives inline code no other marks, inside or around it', () => {
		const inline = parseInline('**bold `a_b_c` here** and `**x** _y_`');
		const codes = inline!.filter((node) =>
			node.marks?.some((mark) => mark.type === 'code'),
		);
		expect(codes.map((node) => node.text)).toEqual(['a_b_c', '**x** _y_']);
		for (const node of codes) expect(node.marks).toEqual([{ type: 'code' }]);
		const schema = buildSchema();
		expect(() =>
			PMNode.fromJSON(schema, { type: 'paragraph', content: inline }).check(),
		).not.toThrow();
	});

	it('drops the link mark for an unsafe href but keeps its text', () => {
		const inline = parseInline('[a](javascript:alert) [b](vbscript:x) [c](/ok)');
		const links = inline!.filter((node) =>
			node.marks?.some((mark) => mark.type === 'link'),
		);
		expect(links.map((node) => node.text)).toEqual(['c']);
		expect(inline!.map((node) => node.text).join('')).toBe('a b c');
	});

	it('nests indented list items under the item above them', () => {
		const blocks = parseMarkdown(
			'- one\n  - one.a\n    - one.a.i\n  - one.b\n- two\n  1. two.1\n  continued\n- three',
		);
		expect(blocks).toHaveLength(1);
		const [one, two, three] = blocks[0].content!;
		expect(blocks[0].content).toHaveLength(3);
		expect(one.content?.map((node) => node.type)).toEqual(['paragraph', 'bullet_list']);
		const nested = one.content![1];
		expect(nested.content).toHaveLength(2);
		expect(nested.content![0].content?.[1].type).toBe('bullet_list');
		expect(
			nested.content![0].content?.[1].content?.[0].content?.[0].content?.[0].text,
		).toBe('one.a.i');
		// The indented plain line is the item's own continuation paragraph
		expect(two.content?.map((node) => node.type)).toEqual([
			'paragraph',
			'ordered_list',
			'paragraph',
		]);
		expect(three.content?.[0].content?.[0].text).toBe('three');
		const schema = buildSchema();
		expect(() => PMNode.fromJSON(schema, blocks[0]).check()).not.toThrow();
	});

	it('nests todos under todos', () => {
		const [list] = parseMarkdown('- [ ] parent\n  - [x] child');
		expect(list.type).toBe('todo_list');
		const child_list = list.content![0].content![1];
		expect(child_list.type).toBe('todo_list');
		expect(child_list.content![0].attrs?.checked).toBe(true);
	});

	it('produces schema-valid nodes', () => {
		const schema = buildSchema();
		const blocks = parseMarkdown(
			'# Title\n\nBody with **bold**\n\n- item\n\n> quote\n\n```js\ncode\n```\n\n---',
		);
		for (const block of blocks) {
			expect(() => PMNode.fromJSON(schema, block)).not.toThrow();
		}
	});
});
