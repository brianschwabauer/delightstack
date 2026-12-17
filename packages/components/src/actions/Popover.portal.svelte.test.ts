// @vitest-environment happy-dom

/**
 * Where Popover portals its panel. CSS anchor positioning drops a trigger that
 * sits in a fixed element placed after the panel, so a trigger inside a fixed
 * bar appended to <body> after `.portals` gets its panel at the end of <body>,
 * and every other trigger keeps it in `.portals`.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import Harness from './PopoverHarness.test.svelte';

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

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

async function open(target: HTMLElement) {
	const props = $state({ opened: false });
	component = mount(Harness, { target, props });
	flushSync();
	props.opened = true;
	flushSync();
	await tick();
	await tick();
	flushSync();
	return document.querySelector('.popover')!.closest('.portal')!;
}

function portals() {
	const element = document.createElement('div');
	element.className = 'portals';
	document.body.append(element);
	return element;
}

describe('Popover portal', () => {
	it('puts the panel in .portals for a trigger in the page', async () => {
		const page = document.body.appendChild(document.createElement('main'));
		const container = portals();
		const portal = await open(page);
		expect(portal.parentElement).toBe(container);
	});

	it('puts the panel at the end of <body> for a trigger in a fixed bar after .portals', async () => {
		portals();
		const bar = document.body.appendChild(document.createElement('div'));
		bar.style.position = 'fixed';
		const portal = await open(bar);
		expect(portal.parentElement).toBe(document.body);
		expect(
			bar.compareDocumentPosition(portal) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});
});
