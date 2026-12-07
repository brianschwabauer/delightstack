/**
 * Building a node view must not flush Svelte's pending work.
 *
 * ProseMirror builds node views from inside view updates, and those run inside
 * Svelte effects: `<Editor>`'s mount attachment, every `suggest()` menu's
 * `$effect`. A `flushSync()` in the constructor re-entered the batch being
 * processed; in async mode the batch it started next time-travelled the outer
 * batch's uncommitted writes away, and a host read its own props as they were
 * before the mount. The observable contract: mounting runs no effect that was
 * already waiting for the next flush.
 */

import { describe, expect, it } from 'vitest';
import { flushSync } from 'svelte';
import { Editor } from '../editor.svelte.js';
import { svelteNodeViews } from './svelte-node-view.svelte.js';
import { defaultBlocks } from '../../blocks/index.js';

describe('SvelteNodeView construction', () => {
	it('leaves pending effects for the scheduler', () => {
		const editor = new Editor({
			blocks: defaultBlocks(),
			content: {
				type: 'doc',
				content: [
					{
						type: 'callout',
						attrs: { variant: 'tip' },
						content: [{ type: 'paragraph', content: [{ type: 'text', text: 'inside' }] }],
					},
				],
			},
		});
		editor.setNodeViews(svelteNodeViews(editor));
		const el = document.createElement('div');
		document.body.appendChild(el);

		let runs = 0;
		const cleanup = $effect.root(() => {
			$effect(() => {
				runs++;
			});
		});
		expect(runs).toBe(0);

		editor.mount(el);
		// The effect queued before the mount is still waiting. (So is the
		// component's `content` attachment: the hole ProseMirror rendered into
		// joins the component's element on the next flush.)
		expect(runs).toBe(0);

		flushSync();
		expect(runs).toBe(1);
		expect(el.querySelector('div.callout [data-editor-content]')?.textContent).toBe(
			'inside',
		);
		cleanup();
		editor.destroy();
		el.remove();
	});
});
