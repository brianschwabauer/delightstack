import { describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { Editor } from '../editor.svelte.js';
import { svelteNodeViews } from '../node-view/svelte-node-view.svelte.js';
import { defaultBlocks } from '../../blocks/index.js';
import type { UploadResult, Uploader } from '../../types/index.js';

// happy-dom lacks URL.createObjectURL
URL.createObjectURL = vi.fn(() => `blob:test-${Math.random()}`);
URL.revokeObjectURL = vi.fn();

function deferredUploader(): Uploader & {
	resolve: (result: UploadResult) => void;
	reject: (error: Error) => void;
	aborted: () => boolean;
} {
	let resolveFn: (result: UploadResult) => void;
	let rejectFn: (error: Error) => void;
	let signal: AbortSignal | null = null;
	return {
		upload(_file, ctx) {
			signal = ctx.signal;
			return new Promise((resolve, reject) => {
				resolveFn = resolve;
				rejectFn = reject;
				ctx.signal.addEventListener('abort', () => reject(new Error('aborted')));
			});
		},
		resolve: (result) => resolveFn(result),
		reject: (error) => rejectFn(error),
		aborted: () => signal?.aborted ?? false,
	};
}

function mountEditor(uploader: Uploader) {
	const editor = new Editor({ blocks: defaultBlocks(), uploader });
	editor.setNodeViews(svelteNodeViews(editor));
	const el = document.createElement('div');
	document.body.appendChild(el);
	editor.mount(el);
	flushSync();
	return { editor, el };
}

function imageFile(name = 'photo.png'): File {
	return new File([new Uint8Array(16)], name, { type: 'image/png' });
}

async function tick() {
	await new Promise((resolve) => setTimeout(resolve, 0));
	flushSync();
}

describe('upload plugin', () => {
	it('keeps an in-flight placeholder out of editor.doc', async () => {
		const uploader = deferredUploader();
		const { editor, el } = mountEditor(uploader);

		editor.uploadFiles([imageFile()]);
		await tick();

		// The placeholder is in the live document, with its blob preview
		expect(
			editor
				.getJSON({ strip_uploading: false })
				.content?.some((node) => node.attrs?.uploading === true),
		).toBe(true);
		// An autosave reading `editor.doc` must not store it
		expect(JSON.stringify(editor.doc)).not.toContain('"uploading":true');
		expect(JSON.stringify(editor.doc)).not.toContain('blob:');
		expect(editor.doc).toEqual(editor.getJSON());

		editor.destroy();
		el.remove();
	});

	it('inserts an optimistic placeholder and swaps in real attrs on completion', async () => {
		const uploader = deferredUploader();
		const { editor, el } = mountEditor(uploader);

		editor.uploadFiles([imageFile()]);
		await tick();

		// Placeholder node present with uploading state
		let image = editor
			.getJSON({ strip_uploading: false })
			.content?.find((node) => node.type === 'image');
		expect(image?.attrs?.uploading).toBe(true);
		expect(String(image?.attrs?.blob_url)).toMatch(/^blob:/);
		expect(editor.uploads).toHaveLength(1);
		// getJSON strips it by default
		expect(editor.getJSON().content?.some((node) => node.type === 'image')).toBe(false);

		uploader.resolve({
			image: { id: 'img_1', width: 800, height: 600, src: 'https://cdn/img_1', alt: '' },
		});
		await tick();

		image = editor.getJSON().content?.find((node) => node.type === 'image');
		expect(image?.attrs?.uploading).toBe(false);
		expect(image?.attrs?.src).toBe('https://cdn/img_1');
		expect(image?.attrs?.image_id).toBe('img_1');
		expect(image?.attrs?.width).toBe(800);
		expect(editor.uploads).toHaveLength(0);

		editor.destroy();
		el.remove();
	});

	it('keeps the size it measured when the server does not know it yet', async () => {
		// happy-dom never loads a picture: this one is 3024 × 4032 at once
		class LoadedImage {
			naturalWidth = 3024;
			naturalHeight = 4032;
			onload: (() => void) | null = null;
			set src(_url: string) {
				queueMicrotask(() => this.onload?.());
			}
		}
		vi.stubGlobal('Image', LoadedImage);
		const uploader = deferredUploader();
		const { editor, el } = mountEditor(uploader);

		editor.uploadFiles([imageFile()]);
		await tick();
		uploader.resolve({ image: { id: 'img_1', src: '/cdn/img_1' } });
		await tick();

		const image = editor.getJSON().content?.find((node) => node.type === 'image');
		expect(image?.attrs).toMatchObject({
			src: '/cdn/img_1',
			width: 3024,
			height: 4032,
			aspect_ratio: 0.75,
		});

		vi.unstubAllGlobals();
		editor.destroy();
		el.remove();
	});

	it('completion does not pollute undo history', async () => {
		const uploader = deferredUploader();
		const { editor, el } = mountEditor(uploader);
		editor.uploadFiles([imageFile()]);
		await tick();
		uploader.resolve({ image: { id: 'x', width: 1, height: 1, src: 'https://cdn/x' } });
		await tick();
		// One undo removes the whole insertion, not the attr swap first
		editor.undo();
		flushSync();
		expect(editor.getJSON().content?.some((node) => node.type === 'image')).toBe(false);
		editor.destroy();
		el.remove();
	});

	it('aborts the upload when the placeholder is deleted', async () => {
		const uploader = deferredUploader();
		const { editor, el } = mountEditor(uploader);
		editor.uploadFiles([imageFile()]);
		await tick();

		let pos = -1;
		editor.state.doc.descendants((node, position) => {
			if (node.type.name === 'image') pos = position;
		});
		editor.deleteNode(pos);
		await tick();

		expect(uploader.aborted()).toBe(true);
		expect(editor.uploads).toHaveLength(0);
		editor.destroy();
		el.remove();
	});

	it('marks the node with an error on failure', async () => {
		const uploader = deferredUploader();
		const { editor, el } = mountEditor(uploader);
		editor.uploadFiles([imageFile()]);
		await tick();
		uploader.reject(new Error('network down'));
		await tick();

		const image = editor
			.getJSON({ strip_uploading: false })
			.content?.find((node) => node.type === 'image');
		expect(image?.attrs?.upload_error).toBe('network down');
		expect(editor.uploads[0]?.error).toBe('network down');
		editor.destroy();
		el.remove();
	});

	it('keeps every placeholder when multiple files are inserted at the selection', async () => {
		// Multiple resolvable uploads at once (deferredUploader holds only one)
		const resolvers: ((result: UploadResult) => void)[] = [];
		const uploader: Uploader = {
			upload(_file, ctx) {
				return new Promise((resolve, reject) => {
					resolvers.push(resolve);
					ctx.signal.addEventListener('abort', () => reject(new Error('aborted')));
				});
			},
		};
		const { editor, el } = mountEditor(uploader);

		// No explicit pos (paste / multi-select file picker): the second insert
		// must not replace the first placeholder via the node selection
		editor.uploadFiles([imageFile('a.png'), imageFile('b.png')]);
		await tick();

		const placeholders = editor
			.getJSON({ strip_uploading: false })
			.content?.filter((node) => node.type === 'image');
		expect(placeholders).toHaveLength(2);
		expect(editor.uploads).toHaveLength(2);

		resolvers[0]({ image: { id: 'img_a', width: 1, height: 1, src: 'https://cdn/a' } });
		resolvers[1]({ image: { id: 'img_b', width: 1, height: 1, src: 'https://cdn/b' } });
		await tick();

		const images = editor.getJSON().content?.filter((node) => node.type === 'image');
		expect(images?.map((node) => node.attrs?.src)).toEqual([
			'https://cdn/a',
			'https://cdn/b',
		]);
		expect(editor.uploads).toHaveLength(0);

		editor.destroy();
		el.remove();
	});

	it('getJSON never emits an empty doc while a lone placeholder is in flight', () => {
		const editor = new Editor({ blocks: defaultBlocks(), uploader: deferredUploader() });
		editor.setContent({
			type: 'doc',
			content: [{ type: 'image', attrs: { uploading: true, upload_id: 'u1' } }],
		});
		const json = editor.getJSON();
		// Stripping the placeholder must not leave `content: []` (doc: block+)
		expect(json.content).toEqual([{ type: 'paragraph' }]);
		expect(() => editor.setContent(json)).not.toThrow();
		editor.destroy();
	});

	it('routes non-image files to the file block', async () => {
		const uploader = deferredUploader();
		const { editor, el } = mountEditor(uploader);
		const doc = new File([new Uint8Array(8)], 'report.pdf', { type: 'application/pdf' });
		editor.uploadFiles([doc]);
		await tick();

		const file = editor
			.getJSON({ strip_uploading: false })
			.content?.find((node) => node.type === 'file');
		expect(file?.attrs?.name).toBe('report.pdf');
		uploader.resolve({
			file: {
				url: 'https://cdn/report.pdf',
				name: 'report.pdf',
				size: 8,
				mime: 'application/pdf',
			},
		});
		await tick();
		const done = editor.getJSON().content?.find((node) => node.type === 'file');
		expect(done?.attrs?.src).toBe('https://cdn/report.pdf');
		editor.destroy();
		el.remove();
	});

	it('undo→redo across a finished upload restores the real attrs', async () => {
		const uploader = deferredUploader();
		const { editor, el } = mountEditor(uploader);
		editor.uploadFiles([imageFile()]);
		await tick();
		uploader.resolve({
			image: { id: 'img_r', width: 4, height: 3, src: 'https://cdn/r' },
		});
		await tick();

		editor.undo();
		flushSync();
		expect(editor.getJSON().content?.some((node) => node.type === 'image')).toBe(false);
		// Redo re-inserts the placeholder version, which the sweep swaps back
		editor.redo();
		flushSync();
		const image = editor
			.getJSON({ strip_uploading: false })
			.content?.find((node) => node.type === 'image');
		expect(image?.attrs?.uploading).toBe(false);
		expect(image?.attrs?.src).toBe('https://cdn/r');
		expect(image?.attrs?.image_id).toBe('img_r');
		editor.destroy();
		el.remove();
	});

	it('undo→redo across an aborted upload marks the placeholder interrupted', async () => {
		const uploader = deferredUploader();
		const { editor, el } = mountEditor(uploader);
		editor.uploadFiles([imageFile()]);
		await tick();

		// Undo removes the placeholder mid-upload, which aborts the request
		editor.undo();
		await tick();
		expect(uploader.aborted()).toBe(true);
		editor.redo();
		flushSync();
		const image = editor
			.getJSON({ strip_uploading: false })
			.content?.find((node) => node.type === 'image');
		expect(image?.attrs?.uploading).toBe(false);
		expect(image?.attrs?.upload_id).toBe(null);
		expect(image?.attrs?.upload_error).toMatch(/interrupted/);
		editor.destroy();
		el.remove();
	});

	it('leaves a placeholder it did not create untouched', () => {
		const editor = new Editor({ blocks: defaultBlocks(), uploader: deferredUploader() });
		const placeholder = {
			type: 'image',
			attrs: { uploading: true, upload_id: 'someone_else', blob_url: 'blob:remote' },
		};
		editor.setContent({
			type: 'doc',
			content: [
				placeholder,
				{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] },
			],
		});
		const before = editor.state.doc.firstChild?.attrs;

		// Any document change runs the orphan sweep
		editor.dispatch(editor.state.tr.insertText('b', editor.state.doc.content.size - 1));

		expect(editor.state.doc.lastChild?.textContent).toBe('ab');
		expect(editor.state.doc.firstChild?.attrs).toEqual(before);
		expect(editor.state.doc.firstChild?.attrs.upload_id).toBe('someone_else');
		expect(editor.state.doc.firstChild?.attrs.uploading).toBe(true);
		editor.destroy();
	});

	it("a peer's in-flight placeholder survives the other editor's edits", async () => {
		const uploader_a = deferredUploader();
		const a = mountEditor(uploader_a);
		const b = mountEditor(deferredUploader());

		a.editor.uploadFiles([imageFile()]);
		await tick();
		let pos = -1;
		a.editor.state.doc.descendants((node, position) => {
			if (node.type.name === 'image') pos = position;
		});
		const remote = a.editor.state.doc.nodeAt(pos);
		if (!remote) throw new Error('placeholder missing');
		expect(remote.attrs.uploading).toBe(true);

		// B receives A's placeholder (as a sync binding would deliver it), then
		// makes its own edit
		b.editor.dispatch(
			b.editor.state.tr.insert(pos, b.editor.schema.nodeFromJSON(remote.toJSON())),
		);
		b.editor.dispatch(b.editor.state.tr.insertText('typed', 1));
		flushSync();

		let received: Record<string, unknown> | null = null;
		b.editor.state.doc.descendants((node) => {
			if (node.type.name === 'image') received = node.attrs;
		});
		expect(b.editor.state.doc.textContent).toContain('typed');
		expect(received).toEqual(remote.attrs);

		// A's finished upload still finds its node
		uploader_a.resolve({
			image: { id: 'img_a', width: 1, height: 1, src: 'https://cdn/a' },
		});
		await tick();
		const done = a.editor.getJSON().content?.find((node) => node.type === 'image');
		expect(done?.attrs?.src).toBe('https://cdn/a');

		a.editor.destroy();
		b.editor.destroy();
		a.el.remove();
		b.el.remove();
	});

	it('destroy() aborts in-flight uploads and revokes their blob previews', async () => {
		const uploader = deferredUploader();
		const { editor, el } = mountEditor(uploader);
		const revoke = vi.mocked(URL.revokeObjectURL);
		revoke.mockClear();
		editor.uploadFiles([imageFile()]);
		await tick();
		const placeholder = editor
			.getJSON({ strip_uploading: false })
			.content?.find((node) => node.type === 'image');
		const blob_url = placeholder?.attrs?.blob_url;
		expect(blob_url).toMatch(/^blob:/);
		expect(editor.uploads).toHaveLength(1);

		editor.destroy();
		expect(uploader.aborted()).toBe(true);
		expect(revoke).toHaveBeenCalledWith(blob_url);
		expect(editor.uploads).toHaveLength(0);
		el.remove();
	});
});
