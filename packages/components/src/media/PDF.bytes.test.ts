// @vitest-environment happy-dom

/**
 * pdf.js transfers `data` to its worker, which detaches the buffer. Handed the
 * caller's own bytes, it emptied the `src` prop, and the download that reads
 * `src` again threw.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';

const handed: unknown[] = [];
vi.mock('pdfjs-dist', () => ({
	version: '6.5.438',
	GlobalWorkerOptions: { workerSrc: 'worker.js' },
	getDocument: (params: { data?: Uint8Array }) => {
		handed.push(params.data);
		// What the real transfer does to the buffer it was given.
		if (params.data)
			structuredClone(params.data.buffer, { transfer: [params.data.buffer] });
		return { promise: new Promise(() => {}), destroy: async () => {} };
	},
}));

const { default: PDF } = await import('./PDF.svelte');

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	handed.length = 0;
	document.body.innerHTML = '';
});

describe('PDF given bytes', () => {
	it.each([
		['an ArrayBuffer', () => new Uint8Array([37, 80, 68, 70]).buffer],
		['a Uint8Array', () => new Uint8Array([37, 80, 68, 70])],
	])('leaves %s it was given intact', async (_label, make) => {
		const src = make();
		const target = document.createElement('div');
		document.body.append(target);
		component = mount(PDF, { target, props: { src } });
		await vi.waitFor(() => expect(handed).toHaveLength(1));
		await tick();
		expect(src.byteLength).toBe(4);
		expect(new Uint8Array(src instanceof ArrayBuffer ? src : src.buffer)[0]).toBe(37);
	});
});
