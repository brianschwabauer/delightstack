// @vitest-environment happy-dom

/**
 * Button states as assistive tech and the keyboard meet them: a disabled link is no link,
 * a busy button keeps focus, an icon button is named by its tooltip, and a disabled split
 * button disables its dropdown half too.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import Button from './Button.svelte';

// happy-dom has no Web Animations API, which Svelte transitions drive
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => ({
			cancel() {},
			commitStyles() {},
			finish() {},
			pause() {},
			play() {},
			currentTime: 0,
			playState: 'finished',
			finished: Promise.resolve(),
			onfinish: null,
		});
	}
});

const mounted: Array<Record<string, unknown>> = [];
afterEach(() => {
	for (const instance of mounted.splice(0)) unmount(instance);
	document.body.innerHTML = '';
});

const text = (value: string) =>
	createRawSnippet(() => ({ render: () => `<span>${value}</span>` }));

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(Button, { target, props }));
	flushSync();
	return target;
}

describe('Button as a link', () => {
	it('drops the href and blocks activation when disabled', () => {
		let clicks = 0;
		const target = render({
			href: '/billing',
			disabled: true,
			children: text('Billing'),
			onclick: () => clicks++,
		});
		const link = target.querySelector('a')!;
		expect(link.hasAttribute('href')).toBe(false);
		expect(link.hasAttribute('disabled')).toBe(false);
		expect(link.getAttribute('aria-disabled')).toBe('true');
		expect(link.getAttribute('tabindex')).toBe('-1');
		expect(link.getAttribute('role')).toBe('link');
		link.click();
		expect(clicks).toBe(0);
	});

	it('is a plain link when enabled', () => {
		const link = render({ href: '/billing', children: text('Billing') }).querySelector(
			'a',
		)!;
		expect(link.getAttribute('href')).toBe('/billing');
		expect(link.hasAttribute('role')).toBe(false);
		expect(link.hasAttribute('aria-disabled')).toBe(false);
	});
});

describe('Button while its action runs', () => {
	it('keeps focus on the button instead of disabling it', async () => {
		let finish = () => {};
		let clicks = 0;
		const target = render({
			children: text('Save'),
			onclick: () => {
				clicks++;
				return new Promise<void>((resolve) => (finish = resolve));
			},
		});
		flushSync();
		const button = target.querySelector('button')!;
		button.focus();
		button.click();
		flushSync();
		expect(button.disabled).toBe(false);
		expect(button.getAttribute('aria-disabled')).toBe('true');
		expect(document.activeElement).toBe(button);
		// A second activation while busy is ignored
		button.click();
		expect(clicks).toBe(1);
		finish();
		await Promise.resolve();
		flushSync();
		expect(button.hasAttribute('aria-disabled')).toBe(false);
	});

	it('keeps the focus ring while busy, unlike a disabled link', () => {
		// The state half of the focus-ring rule in Button.svelte (minus :focus-visible)
		const RING_STATE =
			":not(:disabled):not([aria-disabled='true']:not([aria-busy='true']))";
		const target = render({
			children: text('Save'),
			onclick: () => new Promise<void>(() => {}),
		});
		flushSync();
		const button = target.querySelector('button')!;
		button.focus();
		button.click();
		flushSync();
		expect(button.getAttribute('aria-busy')).toBe('true');
		expect(button.matches(RING_STATE)).toBe(true);

		const link = render({
			href: '/billing',
			disabled: true,
			children: text('Billing'),
		}).querySelector('a')!;
		expect(link.matches(RING_STATE)).toBe(false);
	});

	it('keeps the real disabled attribute when the consumer disables it', () => {
		const button = render({ disabled: true, children: text('Save') }).querySelector(
			'button',
		)!;
		expect(button.disabled).toBe(true);
	});
});

describe('Button naming and parts', () => {
	it('names an icon button by its tooltip', () => {
		const button = render({
			icon: true,
			tooltip: 'Delete',
			children: text('×'),
		}).querySelector('button')!;
		expect(button.getAttribute('aria-label')).toBe('Delete');
	});

	it("keeps the consumer's own name", () => {
		const button = render({
			icon: true,
			tooltip: 'Delete',
			'aria-label': 'Delete row',
			children: text('×'),
		}).querySelector('button')!;
		expect(button.getAttribute('aria-label')).toBe('Delete row');
	});

	it('disables the dropdown half of a disabled split button', () => {
		const target = render({
			disabled: true,
			children: text('Publish'),
			dropdown: createRawSnippet(() => ({ render: () => '<div>More</div>' })),
		});
		expect(target.querySelector<HTMLButtonElement>('.dropdown-trigger')?.disabled).toBe(
			true,
		);
	});

	it('gives the two smallest sizes a real font size', () => {
		const sizes = ['0000', '000'].map(
			(size) =>
				render({ size, children: text('Tag') }).querySelector<HTMLElement>('.button')!
					.style.fontSize,
		);
		expect(sizes).toEqual(['0.625rem', '0.6875rem']);
	});
});
