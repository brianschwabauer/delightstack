// @vitest-environment happy-dom

/**
 * The help text sits in a popover portaled to the end of the page, and focus
 * never moves into it, so a screen reader on the `?` button heard its label and
 * nothing else. The button now points at a hidden copy of the text with
 * `aria-describedby`, there whether or not the popover is open.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import HelpTip from './HelpTip.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const component = mount(HelpTip, {
		target,
		props: props as { label: string },
	});
	teardown = () => unmount(component);
	flushSync();
	return target.querySelector('button')!;
}

function description(button: HTMLButtonElement) {
	const id = button.getAttribute('aria-describedby');
	expect(id).toBeTruthy();
	return document.getElementById(id!)?.textContent?.trim();
}

describe('HelpTip description', () => {
	it('describes the button with its text while closed', () => {
		const button = render({
			label: 'About billing emails',
			text: 'Receipts go to the billing contact.',
		});
		expect(button.getAttribute('aria-expanded')).not.toBe('true');
		expect(description(button)).toBe('Receipts go to the billing contact.');
	});

	it('describes the button with snippet content', () => {
		const button = render({
			label: 'About billing emails',
			children: createRawSnippet(() => ({
				render: () => '<p>Receipts go to the billing contact.</p>',
			})),
		});
		expect(description(button)).toBe('Receipts go to the billing contact.');
	});

	it('keeps the copy hidden, so its links add no tab stops', () => {
		const button = render({
			label: 'About billing emails',
			children: createRawSnippet(() => ({
				render: () => '<p>See <a href="/billing">billing settings</a>.</p>',
			})),
		});
		const copy = document.getElementById(button.getAttribute('aria-describedby')!)!;
		expect(copy.hidden).toBe(true);
		expect(copy.textContent?.trim()).toBe('See billing settings.');
		expect(copy.querySelector('a')).not.toBeNull();
		// The only link on the page is the one in the hidden copy (the closed
		// popover renders nothing), so Tab cannot reach any copy of it
		const reachable = Array.from(document.querySelectorAll('a')).filter(
			(a) => !a.closest('[hidden]'),
		);
		expect(reachable).toHaveLength(0);
	});
});
