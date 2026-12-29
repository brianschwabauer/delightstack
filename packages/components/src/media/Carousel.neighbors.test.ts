// @vitest-environment happy-dom

/**
 * At rest only the active slide paints. The neighbors sit exactly at the
 * carousel's clip edge, so when the carousel's box landed on a fractional
 * position the compositor showed one pixel column of each of them. While the
 * list moves (a drag, a slide, the slide-back after a short drag, a fade)
 * the slides that come into view must still paint.
 *
 * happy-dom resolves neither CSS nesting nor the component's stylesheet, so the
 * rule is taken from the compiled component, written out flat, and added to
 * the page. happy-dom also has no Web Animations API: the stub below keeps
 * each animation running until the test finishes it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { compile } from 'svelte/compiler';
import Carousel from './Carousel.svelte';

// Under happy-dom, import.meta.url isn't a file: address
const source = readFileSync(join(import.meta.dirname, 'Carousel.svelte'), 'utf8');

type FakeAnimation = {
	id: string;
	playState: AnimationPlayState;
	finished: Promise<FakeAnimation>;
	commitStyles(): void;
	finish(): void;
	cancel(): void;
};

const animations = new Map<Element, FakeAnimation[]>();

beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	proto.animate = function (
		this: Element,
		_keyframes: unknown,
		options?: number | KeyframeAnimationOptions,
	) {
		let resolve!: (animation: FakeAnimation) => void;
		let reject!: (reason: unknown) => void;
		const finished = new Promise<FakeAnimation>((res, rej) => {
			resolve = res;
			reject = rej;
		});
		finished.catch(() => {});
		const animation: FakeAnimation = {
			id: (typeof options === 'object' && options.id) || '',
			playState: 'running',
			finished,
			commitStyles() {},
			finish() {
				if (animation.playState !== 'running') return;
				animation.playState = 'finished';
				resolve(animation);
			},
			cancel() {
				if (animation.playState === 'running') reject(new Error('AbortError'));
				animation.playState = 'idle';
			},
		};
		animations.set(this, [...(animations.get(this) ?? []), animation]);
		return animation;
	};
	proto.getAnimations = function (this: Element) {
		return (animations.get(this) ?? []).filter((a) => a.playState === 'running');
	};
});

const css = compile(source, {
	css: 'external',
	filename: 'Carousel.svelte',
}).css!.code.replace(/\/\*[\s\S]*?\*\//g, '');

/** The at-rest rule nested in `.items`, written out flat for the given scoping class */
const atRestRule = (scope: string) => {
	const match = css.match(/&(:not\(\.dragging[^{]*)\{([^}]*)\}/);
	expect(match).not.toBeNull();
	const selector = `.items:where(.${scope})${match![1]}`.replace(
		/svelte-[a-z0-9]+/g,
		scope,
	);
	return `${selector} {${match![2]}}`;
};

let component: Record<string, (...args: unknown[]) => unknown> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	animations.clear();
	document.head.innerHTML = '';
	document.body.innerHTML = '';
});

const settle = async () => {
	for (let i = 0; i < 5; i++) await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
	flushSync();
};

const ITEMS = ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg'];

async function setup(props: Record<string, unknown> = {}) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Carousel, {
		target,
		props: { inline: true, slide: 0, items: ITEMS, ...props },
	}) as typeof component;
	await settle();
	const list = target.querySelector('ul.items') as HTMLElement;
	const scope = Array.from(list.classList).find((name) => name.startsWith('svelte-'))!;
	const style = document.createElement('style');
	// `visible` is the initial value; happy-dom reports "" for it unless it's set.
	style.textContent = `body { visibility: visible; }\n${atRestRule(scope)}`;
	document.head.append(style);
	const slide = (i: number) =>
		list.querySelector(`li.item[data-index="${i}"]`) as HTMLElement;
	const visibility = (i: number) => getComputedStyle(slide(i)).visibility;
	/** Finishes every running animation on the list and its slides */
	const finishAll = async () => {
		for (const [, running] of animations) running.forEach((a) => a.finish());
		await settle();
		await settle();
	};
	return { list, slide, visibility, finishAll };
}

describe('Carousel neighbors', () => {
	it('paints only the active slide at rest', async () => {
		const { list, visibility } = await setup();
		expect(list.querySelectorAll('li.item').length).toBe(5);
		expect(visibility(0)).toBe('visible');
		for (const i of [1, 2, 3, 4]) expect(visibility(i)).toBe('hidden');
	});

	it('paints both slides while a slide transition runs, and only the new one after', async () => {
		const { list, visibility, finishAll } = await setup({ transition: 'slide' });
		component!.nextSlide(1, 'keyboard');
		await settle();
		expect(list.classList.contains('transitioning')).toBe(true);
		expect(visibility(0)).toBe('visible');
		expect(visibility(1)).toBe('visible');

		await finishAll();
		expect(list.classList.contains('transitioning')).toBe(false);
		expect(visibility(1)).toBe('visible');
		expect(visibility(0)).toBe('hidden');
		expect(visibility(2)).toBe('hidden');
	});

	it('paints both slides while wrapping from the first slide to the last', async () => {
		const { list, visibility, finishAll } = await setup({ transition: 'slide' });
		component!.prevSlide(1, 'button');
		await settle();
		expect(list.classList.contains('transitioning')).toBe(true);
		expect(list.querySelector('li.item.active')?.getAttribute('data-index')).toBe('4');
		expect(visibility(4)).toBe('visible');
		expect(visibility(0)).toBe('visible');

		await finishAll();
		expect(visibility(4)).toBe('visible');
		expect(visibility(0)).toBe('hidden');
	});

	it('paints the neighbors during a drag and while the list slides back', async () => {
		const { list, slide, visibility, finishAll } = await setup();
		const pointer = (type: string, x: number) =>
			new PointerEvent(type, {
				pointerId: 1,
				isPrimary: true,
				clientX: x,
				clientY: 100,
				bubbles: true,
				cancelable: true,
			});
		slide(0).dispatchEvent(pointer('pointerdown', 300));
		await settle();
		expect(list.classList.contains('dragging')).toBe(true);
		// Slow and short: not far or fast enough to change slides
		for (const x of [310, 320, 330, 340]) {
			await new Promise((r) => setTimeout(r, 40));
			slide(0).dispatchEvent(pointer('pointermove', x));
		}
		await settle();
		expect(list.classList.contains('swiping')).toBe(true);
		expect(visibility(4)).toBe('visible');
		expect(visibility(1)).toBe('visible');

		await new Promise((r) => setTimeout(r, 40));
		slide(0).dispatchEvent(pointer('pointerup', 340));
		await settle();
		expect(list.classList.contains('dragging')).toBe(false);
		expect(list.classList.contains('swiping')).toBe(false);
		expect(list.classList.contains('settling')).toBe(true);
		expect(list.querySelector('li.item.active')?.getAttribute('data-index')).toBe('0');
		expect(visibility(4)).toBe('visible');
		expect(visibility(1)).toBe('visible');

		await finishAll();
		expect(list.classList.contains('settling')).toBe(false);
		expect(visibility(0)).toBe('visible');
		expect(visibility(4)).toBe('hidden');
		expect(visibility(1)).toBe('hidden');
	});

	it('clears the slide-back state when its animation is cancelled', async () => {
		const { list, slide } = await setup();
		slide(0).dispatchEvent(
			new PointerEvent('pointerdown', { pointerId: 1, isPrimary: true, bubbles: true }),
		);
		slide(0).dispatchEvent(
			new PointerEvent('pointerup', { pointerId: 1, isPrimary: true, bubbles: true }),
		);
		await settle();
		// A tap slides the list back too
		expect(list.classList.contains('settling')).toBe(true);
		for (const running of animations.get(list) ?? []) running.cancel();
		await settle();
		await settle();
		expect(list.classList.contains('settling')).toBe(false);
	});

	it('paints the outgoing slide for the length of a fade', async () => {
		const { list, slide, visibility, finishAll } = await setup({ transition: 'fade' });
		component!.nextSlide(1, 'button');
		await settle();
		expect(list.classList.contains('transitioning')).toBe(false);
		expect(slide(0).style.visibility).toBe('visible');
		expect(visibility(0)).toBe('visible');
		expect(visibility(1)).toBe('visible');

		await finishAll();
		expect(slide(0).style.visibility).toBe('');
		expect(visibility(0)).toBe('hidden');
		expect(visibility(1)).toBe('visible');
	});
});
