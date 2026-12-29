import { describe, expect, it } from 'vitest';
import { flushSync } from 'svelte';
import { Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { Editor } from './editor.svelte.js';
import { imageBlock } from '../blocks/image.js';
import { DelightError } from '@delightstack/utilities';
import type { BlockSpec, JSONContent } from '../types/index.js';

function textDoc(...paragraphs: string[]): JSONContent {
	return {
		type: 'doc',
		content: paragraphs.map((text) => ({
			type: 'paragraph',
			content: text ? [{ type: 'text', text }] : [],
		})),
	};
}

describe('Editor', () => {
	it('creates an empty doc by default and reports is_empty', () => {
		const editor = new Editor();
		expect(editor.is_empty).toBe(true);
		expect(editor.doc.type).toBe('doc');
		editor.destroy();
	});

	it('applies transactions through the dispatch funnel and updates reactive state', () => {
		const editor = new Editor({ content: textDoc('hello') });
		expect(editor.is_empty).toBe(false);
		const events: string[] = [];
		editor.on('update', () => events.push('update'));

		const { state } = editor;
		editor.dispatch(state.tr.insertText(' world', state.doc.content.size - 1));
		flushSync();
		expect(editor.getText()).toBe('hello world');
		expect(events).toEqual(['update']);
		editor.destroy();
	});

	it('supports dispatch wrappers (collab seam)', () => {
		const editor = new Editor({ content: textDoc('a') });
		const seen: boolean[] = [];
		const unwrap = editor.wrapDispatch((tr, next) => {
			seen.push(tr.docChanged);
			next(tr);
		});
		editor.dispatch(editor.state.tr.insertText('b', 2));
		expect(seen).toEqual([true]);
		expect(editor.getText()).toBe('ab');
		unwrap();
		editor.dispatch(editor.state.tr.insertText('c', 3));
		expect(seen).toEqual([true]);
		editor.destroy();
	});

	it('tracks undo/redo depth', () => {
		const editor = new Editor({ content: textDoc('x') });
		expect(editor.can_undo).toBe(false);
		editor.dispatch(editor.state.tr.insertText('y', 2));
		flushSync();
		expect(editor.can_undo).toBe(true);
		expect(editor.can_redo).toBe(false);
		editor.undo();
		flushSync();
		expect(editor.getText()).toBe('x');
		expect(editor.can_redo).toBe(true);
		editor.destroy();
	});

	it('toggles marks and reports active_marks', () => {
		const editor = new Editor({ content: textDoc('bold me') });
		editor.dispatch(
			editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 5)),
		);
		editor.toggleMark('bold');
		flushSync();
		expect(editor.active_marks.bold).toBe(true);
		expect(editor.doc.content?.[0].content?.[0].marks?.[0].type).toBe('bold');
		editor.destroy();
	});

	it('sets and toggles block types', () => {
		const editor = new Editor({ content: textDoc('title') });
		editor.setBlock('heading', { level: 2 });
		flushSync();
		expect(editor.active_block?.name).toBe('heading');
		expect(editor.active_block?.attrs.level).toBe(2);
		// Toggling the same type returns to paragraph
		editor.setBlock('heading', { level: 2 });
		flushSync();
		expect(editor.active_block?.name).toBe('paragraph');
		editor.destroy();
	});

	it('inserts blocks', () => {
		const editor = new Editor({ content: textDoc('a') });
		editor.insertBlock('horizontal_rule');
		const types = editor.doc.content?.map((node) => node.type);
		expect(types).toContain('horizontal_rule');
		editor.destroy();
	});

	it('leaves the caret below a block inserted complete, and on one inserted bare', () => {
		const editor = new Editor({
			content: textDoc('a'),
			blocks: [imageBlock as unknown as BlockSpec],
		});
		editor.insertBlock('image', { src: 'https://example.com/a.png' });
		editor.dispatch(editor.state.tr.insertText('below'));
		expect(editor.doc.content?.map((node) => node.type)).toContain('image');
		expect(editor.doc.content?.at(-1)?.content?.[0].text).toBe('belowa');
		editor.insertBlock('image');
		expect(editor.state.selection.toJSON().type).toBe('node');
		editor.destroy();
	});

	it('assigns unique block ids via appendTransaction', () => {
		const editor = new Editor({ content: textDoc('one', 'two') });
		editor.dispatch(editor.state.tr.insertText('!', 4));
		const ids = editor.doc.content?.map((node) => node.attrs?.block_id);
		expect(ids).toHaveLength(2);
		expect(ids?.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
		expect(new Set(ids).size).toBe(2);
		editor.destroy();
	});

	it('block id assignment does not pollute undo history', () => {
		const editor = new Editor({ content: textDoc('a') });
		editor.dispatch(editor.state.tr.insertText('b', 2));
		editor.undo();
		flushSync();
		expect(editor.getText()).toBe('a');
		expect(editor.can_undo).toBe(false);
		editor.destroy();
	});

	it('a history implementation takes over undo, redo and their availability', () => {
		const calls: string[] = [];
		let available = true;
		const editor = new Editor({
			content: textDoc('a'),
			history: () => ({
				plugins: [],
				undo: () => {
					calls.push('undo');
					return true;
				},
				redo: () => {
					calls.push('redo');
					return true;
				},
				canUndo: () => available,
				canRedo: () => !available,
			}),
		});

		flushSync();
		expect(editor.can_undo).toBe(true);
		expect(editor.can_redo).toBe(false);

		expect(editor.undo()).toBe(true);
		expect(editor.redo()).toBe(true);
		expect(calls).toEqual(['undo', 'redo']);

		// prosemirror-history is not installed, so its own stack must not be what
		// the editor reports — a CRDT binding owns undo entirely or not at all.
		available = false;
		editor.dispatch(editor.state.tr.insertText('b', 2));
		flushSync();
		expect(editor.can_undo).toBe(false);
		expect(editor.can_redo).toBe(true);
		editor.destroy();
	});

	it('getJSON strips uploading nodes by default', () => {
		const editor = new Editor({
			blocks: [
				{
					name: 'stub_media',
					schema: {
						group: 'block',
						atom: true,
						attrs: { uploading: { default: false }, upload_id: { default: null } },
					},
				},
			],
			content: {
				type: 'doc',
				content: [
					{ type: 'paragraph', content: [{ type: 'text', text: 'keep' }] },
					{ type: 'stub_media', attrs: { uploading: true, upload_id: 'u1' } },
				],
			},
		});
		expect(editor.getJSON().content?.map((node) => node.type)).toEqual(['paragraph']);
		expect(editor.getJSON({ strip_uploading: false }).content).toHaveLength(2);
		editor.destroy();
	});

	it('setContent replaces the doc without history by default', () => {
		const editor = new Editor({ content: textDoc('old') });
		editor.setContent(textDoc('new'));
		flushSync();
		expect(editor.getText()).toBe('new');
		expect(editor.can_undo).toBe(false);
		editor.destroy();
	});

	it("setContent keeps a history factory's plugin state by replacing through a transaction", () => {
		// A plugin standing in for a CRDT binding: its state counts the
		// transactions it has seen and must survive a content swap
		const seen_key = new PluginKey<number>('seen');
		const seen = new Plugin<number>({
			key: seen_key,
			state: { init: () => 0, apply: (tr, count) => (tr.docChanged ? count + 1 : count) },
		});
		const editor = new Editor({ content: textDoc('old'), history: () => [seen] });
		editor.dispatch(editor.state.tr.insertText('!', 4));
		const before = seen_key.getState(editor.state) ?? 0;
		expect(before).toBeGreaterThan(0);

		editor.setContent(textDoc('new'));
		expect(editor.getText()).toBe('new');
		// A fresh EditorState would have re-run `init` and dropped it to 0
		expect(seen_key.getState(editor.state)).toBeGreaterThan(before);
		editor.destroy();
	});

	it('shows a transaction a plugin view dispatches while the view is built', () => {
		// A CRDT binding projects its document from its plugin view's
		// constructor, before `mount()` has stored the view it is building.
		let projected = false;
		const projector = new Plugin({
			view(view) {
				if (!projected) {
					projected = true;
					view.dispatch(view.state.tr.insertText('projected', 1));
				}
				return {};
			},
		});
		const editor = new Editor({ content: textDoc(''), history: () => [projector] });
		const el = document.createElement('div');
		document.body.appendChild(el);
		editor.mount(el);
		expect(editor.getText()).toBe('projected');
		expect(el.textContent).toBe('projected');
		editor.destroy();
		el.remove();
	});

	it('validateLink applies the built-in scheme check, then link.validate', () => {
		const editor = new Editor({
			link: {
				validate: (href) =>
					href.includes('blocked.example')
						? null
						: href.startsWith('http')
							? href
							: `https://example.com${href}`,
			},
		});
		expect(editor.validateLink(' https://x.co ')).toBe('https://x.co');
		expect(editor.validateLink('javascript:alert(1)')).toBeNull();
		expect(editor.validateLink('https://blocked.example/a')).toBeNull();
		expect(editor.validateLink('/docs')).toBe('https://example.com/docs');
		// A normalizer cannot hand back something the built-in check refuses
		const sneaky = new Editor({ link: { validate: () => 'javascript:alert(1)' } });
		expect(sneaky.validateLink('https://x.co')).toBeNull();
		editor.destroy();
		sneaky.destroy();
	});

	it('never renders an unsafe link href into the live DOM', () => {
		const editor = new Editor({
			content: {
				type: 'doc',
				content: [
					{
						type: 'paragraph',
						content: [
							{
								type: 'text',
								text: 'x',
								marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
							},
						],
					},
				],
			},
		});
		const el = document.createElement('div');
		editor.mount(el);
		expect(el.querySelector('a')?.hasAttribute('href')).toBe(false);
		editor.destroy();
	});

	it('registers block commands into the registry', () => {
		const editor = new Editor({
			blocks: [
				{
					name: 'thing',
					schema: { group: 'block', atom: true },
					commands: [
						{
							name: 'thing',
							label: 'Thing',
							run: (e) => e.insertBlock('thing'),
						},
					],
				},
			],
		});
		expect(editor.commands.get('thing')).toBeDefined();
		expect(editor.run('thing')).toBe(true);
		expect(editor.doc.content?.some((node) => node.type === 'thing')).toBe(true);
		editor.destroy();
	});

	it('throws DelightError on invalid content', () => {
		expect(
			() => new Editor({ content: { type: 'doc', content: [{ type: 'nope' }] } }),
		).toThrow(/Invalid editor content/);
	});

	it('rejects content whose structure the schema does not allow', () => {
		const editor = new Editor({ content: textDoc('keep') });
		const invalid: JSONContent[] = [
			// Text straight under doc
			{ type: 'doc', content: [{ type: 'text', text: 'loose' }] },
			// A paragraph inside a heading
			{
				type: 'doc',
				content: [
					{
						type: 'heading',
						attrs: { level: 2 },
						content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }],
					},
				],
			},
		];
		for (const content of invalid) {
			let caught: unknown;
			try {
				editor.setContent(content);
			} catch (error) {
				caught = error;
			}
			expect(DelightError.is(caught) && caught.code).toBe('invalid_editor_content');
			expect(() => new Editor({ content })).toThrow(/Invalid editor content/);
		}
		expect(editor.getText()).toBe('keep');
		editor.setContent(textDoc('valid'));
		expect(editor.getText()).toBe('valid');
		editor.destroy();
	});

	it('assigns block ids on load, before any edit', () => {
		const ids = (editor: Editor) =>
			editor.getJSON().content?.map((node) => node.attrs?.block_id) ?? [];
		const valid = (list: unknown[]) =>
			list.length > 0 && list.every((id) => typeof id === 'string' && id.length > 0);

		const editor = new Editor({ content: textDoc('one', 'two') });
		expect(valid(ids(editor))).toBe(true);
		expect(new Set(ids(editor)).size).toBe(2);

		editor.setContent(textDoc('three'));
		expect(valid(ids(editor))).toBe(true);

		const readonly = new Editor({ content: textDoc('ro'), editable: false });
		expect(valid(ids(readonly))).toBe(true);

		// Ids the content already carries are kept
		const kept = new Editor({
			content: {
				type: 'doc',
				content: [
					{
						type: 'paragraph',
						attrs: { block_id: 'existing_id1' },
						content: [{ type: 'text', text: 'a' }],
					},
					{ type: 'paragraph', content: [{ type: 'text', text: 'b' }] },
				],
			},
		});
		const kept_ids = ids(kept);
		expect(kept_ids[0]).toBe('existing_id1');
		expect(valid(kept_ids)).toBe(true);

		editor.destroy();
		readonly.destroy();
		kept.destroy();
	});
});
