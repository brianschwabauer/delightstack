import { describe, expect, it } from 'vitest';
import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { Editor } from './editor.svelte.js';

function mount(): { editor: Editor; view: EditorView } {
	const editor = new Editor({
		content: { type: 'doc', content: [{ type: 'paragraph' }] },
	});
	const el = document.createElement('div');
	document.body.appendChild(el);
	editor.mount(el);
	const view = editor.view!;
	view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
	return { editor, view };
}

/** Types `text` one character at a time, through the input rules. */
function type(view: EditorView, text: string): void {
	for (const char of text) {
		const { from, to } = view.state.selection;
		const insert = () => view.state.tr.insertText(char, from, to);
		const handled = view.someProp('handleTextInput', (f) =>
			f(view, from, to, char, insert),
		);
		if (!handled) view.dispatch(insert());
	}
}

describe('to-do input rule', () => {
	it('`[x] ` makes a checked item, and the attr lands on the item, not the list', () => {
		const { editor, view } = mount();
		type(view, '[x] ');
		const list = editor.getJSON().content?.[0];
		expect(list?.type).toBe('todo_list');
		expect(list?.attrs).not.toHaveProperty('checked');
		expect(list?.content?.[0].type).toBe('todo_item');
		expect(list?.content?.[0].attrs?.checked).toBe(true);
		editor.destroy();
	});

	it('`[] ` makes an unchecked item', () => {
		const { editor, view } = mount();
		type(view, '[] ');
		const item = editor.getJSON().content?.[0].content?.[0];
		expect(item?.type).toBe('todo_item');
		expect(item?.attrs?.checked).toBe(false);
		editor.destroy();
	});
});

/** The document as `type:text` lines, enough to read a shape at a glance. */
function outline(editor: Editor): string[] {
	const lines: string[] = [];
	editor.state.doc.forEach((node) => {
		lines.push(`${node.type.name}:${node.textContent}`);
	});
	return lines;
}

function press(view: EditorView, key: string): void {
	const event = new KeyboardEvent('keydown', { key, cancelable: true });
	view.someProp('handleKeyDown', (f) => f(view, event));
}

/** Every linked run as `text -> href`. */
function links(editor: Editor): string[] {
	const found: string[] = [];
	editor.state.doc.descendants((node) => {
		const link = node.marks.find((mark) => mark.type.name === 'link');
		if (link) found.push(`${node.text} -> ${link.attrs.href}`);
	});
	return found;
}

describe('divider input rule', () => {
	it('leaves the caret on the line below, so typing on keeps the divider', () => {
		const { editor, view } = mount();
		type(view, '---after');
		expect(outline(editor)).toEqual(['horizontal_rule:', 'paragraph:after']);
		editor.destroy();
	});

	it('keeps the text that was after the caret', () => {
		const { editor, view } = mount();
		type(view, 'rest');
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
		type(view, '---');
		expect(outline(editor)).toEqual(['horizontal_rule:', 'paragraph:rest']);
		editor.destroy();
	});

	it('is where the inserted divider leaves the caret too', () => {
		const { editor, view } = mount();
		editor.insertBlock('horizontal_rule');
		type(view, 'x');
		expect(outline(editor)).toEqual(['horizontal_rule:', 'paragraph:x']);
		editor.destroy();
	});
});

describe('code fences', () => {
	it('open on Enter, with the language', () => {
		const { editor, view } = mount();
		type(view, '```js');
		press(view, 'Enter');
		type(view, 'a');
		expect(outline(editor)).toEqual(['code_block:a']);
		expect(editor.state.doc.firstChild?.attrs.language).toBe('js');
		editor.destroy();
	});

	it('close on Enter after two empty lines', () => {
		const { editor, view } = mount();
		type(view, '``` ');
		type(view, 'a');
		for (let i = 0; i < 3; i += 1) press(view, 'Enter');
		type(view, 'b');
		expect(outline(editor)).toEqual(['code_block:a', 'paragraph:b']);
		editor.destroy();
	});

	it('are left with the down arrow at the end of the document', () => {
		const { editor, view } = mount();
		type(view, '``` ');
		type(view, 'a');
		press(view, 'ArrowDown');
		type(view, 'b');
		expect(outline(editor)).toEqual(['code_block:a', 'paragraph:b']);
		editor.destroy();
	});
});

describe('typed links', () => {
	it('links a URL when the word is finished, without the sentence punctuation', () => {
		const { editor, view } = mount();
		type(view, 'see https://a.co/x_(y), and (https://b.co) ');
		expect(links(editor)).toEqual([
			'https://a.co/x_(y) -> https://a.co/x_(y)',
			'https://b.co -> https://b.co',
		]);
		expect(editor.state.doc.textContent).toBe(
			'see https://a.co/x_(y), and (https://b.co) ',
		);
		editor.destroy();
	});

	it('links a URL that Enter finishes', () => {
		const { editor, view } = mount();
		type(view, 'https://a.co/x');
		press(view, 'Enter');
		expect(links(editor)).toEqual(['https://a.co/x -> https://a.co/x']);
		expect(editor.state.doc.childCount).toBe(2);
		editor.destroy();
	});

	it('turns [text](url) into a link and types on in plain text', () => {
		const { editor, view } = mount();
		type(view, 'a [link](https://a.co) b');
		expect(links(editor)).toEqual(['link -> https://a.co']);
		expect(editor.state.doc.textContent).toBe('a link b');
		editor.destroy();
	});

	it('leaves an unsafe address as text', () => {
		const { editor, view } = mount();
		type(view, '[x](javascript:alert) ');
		expect(links(editor)).toEqual([]);
		editor.destroy();
	});
});

describe('first_heading_level', () => {
	it('moves `# `, Mod-Alt-1 and the Heading 1 command together', () => {
		const editor = new Editor({
			first_heading_level: 1,
			content: { type: 'doc', content: [{ type: 'paragraph' }] },
		});
		const el = document.createElement('div');
		editor.mount(el);
		const view = editor.view!;
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
		type(view, '# ');
		expect(editor.state.doc.firstChild?.attrs.level).toBe(1);
		editor.setBlock('paragraph');
		expect(editor.commands.get('heading_1')?.label).toBe('Heading 1');
		editor.run('heading_1');
		expect(editor.state.doc.firstChild?.attrs.level).toBe(1);
		editor.destroy();
	});
});
