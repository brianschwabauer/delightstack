// @vitest-environment happy-dom

/**
 * A click beside the content closes the lightbox. It used to close only for a
 * press shorter than 150ms, and never for a `custom` slide, whose outermost
 * element covers the whole slide.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import Carousel from './Carousel.svelte';

// happy-dom has no Web Animations API; nothing animated is under test
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	proto.getAnimations = () => [];
	proto.animate = () => ({
		cancel() {},
		commitStyles() {},
		finish() {},
		playState: 'finished',
		finished: Promise.resolve(),
	});
});

let teardown: (() => void) | undefined;
afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function setup(html: string, props: { inline?: boolean } = {}) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const onclose = vi.fn();
	const custom = createRawSnippet(() => ({ render: () => html })) as never;
	const carousel = mount(Carousel, {
		target,
		props: {
			items: [
				{ type: 'custom' as const, src: 'a', id: 'a' },
				{ type: 'custom' as const, src: 'b', id: 'b' },
			],
			slide: 0,
			custom,
			onclose,
			disable_entry_exit_animation: true,
			...props,
		},
	});
	teardown = () => void unmount(carousel, { outro: false });
	flushSync();
	await wait(20);
	flushSync();
	const find = (selector: string) =>
		target.querySelector<HTMLElement>(`.item.active ${selector}`)!;
	return { find, onclose };
}

/** A press of `held` ms that ends `moved` px to the right */
async function press(el: HTMLElement, { held = 0, moved = 0 } = {}) {
	const fire = (type: string, x: number) =>
		el.dispatchEvent(
			new PointerEvent(type, {
				bubbles: true,
				cancelable: true,
				pointerId: 1,
				isPrimary: true,
				button: 0,
				clientX: x,
				clientY: 100,
			}),
		);
	fire('pointerdown', 100);
	if (held) await wait(held);
	if (moved) fire('pointermove', 100 + moved);
	fire('pointerup', 100 + moved);
	await wait(10);
}

const WRAPPED = '<div class="wrap"><div class="page">Page</div></div>';

describe('a click on the lightbox background', () => {
	it('closes beside the content of a custom slide, also when the button is held a moment', async () => {
		const { find, onclose } = await setup(WRAPPED);
		await press(find('.wrap'), { held: 250, moved: 2 });
		expect(onclose).toHaveBeenCalledTimes(1);
	});

	it('leaves it open for a click on the content', async () => {
		const { find, onclose } = await setup(WRAPPED);
		await press(find('.page'));
		expect(onclose).not.toHaveBeenCalled();
	});

	it('leaves it open when the outermost element is the content itself', async () => {
		const { find, onclose } = await setup('<canvas class="content"></canvas>');
		await press(find('.content'));
		expect(onclose).not.toHaveBeenCalled();
	});

	it('leaves it open after a drag or a long press', async () => {
		const { find, onclose } = await setup(WRAPPED);
		await press(find('.wrap'), { held: 20, moved: 40 });
		await press(find('.wrap'), { held: 700 });
		expect(onclose).not.toHaveBeenCalled();
	});

	it('does nothing in an inline carousel', async () => {
		const { find, onclose } = await setup(WRAPPED, { inline: true });
		await press(find('.wrap'));
		expect(onclose).not.toHaveBeenCalled();
	});
});
