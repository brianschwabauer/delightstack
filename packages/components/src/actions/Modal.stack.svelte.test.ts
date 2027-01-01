// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { expect, test } from 'vitest';
import Modal from './Modal.svelte';

const depthOf = (el: Element) =>
	(el as HTMLElement).style.getPropertyValue('--_depth') || '0';

test('a dialog opened over another stands, with its backdrop, over that one', async () => {
	const first = mount(Modal, {
		target: document.body,
		props: { open: true, title: 'One' },
	});
	flushSync();
	const second = mount(Modal, {
		target: document.body,
		props: { open: true, title: 'Two' },
	});
	flushSync();
	expect(Array.from(document.querySelectorAll('.modal'), depthOf)).toEqual(['0', '1']);
	expect(Array.from(document.querySelectorAll('.modal-bg'), depthOf)).toEqual(['0', '1']);
	await unmount(second);
	await unmount(first);
});
