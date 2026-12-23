// @vitest-environment happy-dom

/**
 * A Modal moves focus into itself as it opens: onto an element marked `autofocus`,
 * otherwise the dialog itself. It left focus on the opener behind it.
 * The page behind doesn't scroll while it is open.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import { preloadFocusTrap } from '@delightstack/utilities';
import Modal from './Modal.svelte';

beforeAll(() => preloadFocusTrap());

// happy-dom has no Web Animations API, which Svelte transitions drive. These
// animations finish on the next task, so a closed dialog really unmounts.
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => {
			const animation = {
				cancel() {},
				commitStyles() {},
				finish() {},
				pause() {},
				play() {},
				currentTime: 0,
				playState: 'finished',
				finished: Promise.resolve(),
				onfinish: null as null | (() => void),
			};
			setTimeout(() => animation.onfinish?.());
			return animation;
		};
	}
});

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	document.body.style.overflow = '';
});

const settle = async () => {
	for (let i = 0; i < 3; i++) {
		flushSync();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	flushSync();
};

async function openModal(body: string) {
	const opener = document.createElement('button');
	opener.id = 'opener';
	document.body.append(opener);
	const target = document.createElement('div');
	document.body.append(target);
	const children = createRawSnippet(() => ({ render: () => `<div>${body}</div>` }));
	const props = $state({ open: false, title: 'Settings', children });
	component = mount(Modal, { target, props });
	opener.focus();
	props.open = true;
	await settle();
	return props;
}

describe('Modal initial focus', () => {
	it('focuses the dialog itself, and gives focus back on close', async () => {
		const props = await openModal('<input aria-label="Name" />');
		expect(document.activeElement?.getAttribute('role')).toBe('dialog');
		props.open = false;
		await settle();
		expect(document.activeElement?.id).toBe('opener');
	});

	it('focuses an element marked autofocus', async () => {
		await openModal(
			'<input aria-label="First" /><input aria-label="Second" autofocus />',
		);
		expect(document.activeElement?.getAttribute('aria-label')).toBe('Second');
	});
});

describe('Modal scroll lock', () => {
	it('stops the page from scrolling until the dialog has closed', async () => {
		const props = await openModal('<p>Body</p>');
		expect(document.body.style.overflow).toBe('hidden');
		props.open = false;
		await settle();
		expect(document.querySelector('[role="dialog"]')).toBeNull();
		expect(document.body.style.overflow).toBe('');
	});
});
