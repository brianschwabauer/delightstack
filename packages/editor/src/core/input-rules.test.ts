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
