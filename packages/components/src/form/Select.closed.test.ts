// @vitest-environment happy-dom

/**
 * A closed Select rendered every option inside its hidden panel, so a Select
 * with 5,000 options kept 5,000 elements in the page. The options now render
 * while the panel shows, and stay until it has finished closing.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Select from './Select.svelte';

// happy-dom has no popover API: a flag stands in for the top layer
const shown = new WeakSet<Element>();
const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
const native_matches = window.Element.prototype.matches;
beforeAll(() => {
	proto.showPopover = function (this: Element) {
		shown.add(this);
	};
	proto.hidePopover = function (this: Element) {
		shown.delete(this);
	};
	// …and no Web Animations: no transition runs unless a test sets one
	proto.getAnimations = () => [];
	window.Element.prototype.matches = function (this: Element, selector: string) {
		if (selector === ':popover-open') return shown.has(this);
		return native_matches.call(this, selector);
	};
});
afterAll(() => {
	delete proto.showPopover;
	delete proto.hidePopover;
	delete proto.getAnimations;
	window.Element.prototype.matches = native_matches;
});

let teardown: (() => void) | undefined;
afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

const MANY = Array.from({ length: 5000 }, (_, i) => ({
	value: `v${i}`,
	label: `Option ${i}`,
}));

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const component = mount(Select, { target, props });
	teardown = () => unmount(component);
	flushSync();
	const trigger = target.querySelector<HTMLElement>('[role="combobox"]')!;
	const options = () => target.querySelectorAll('[role="option"]').length;
	return { target, trigger, options };
}

function press(element: HTMLElement, key: string) {
	element.dispatchEvent(
		new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
	);
	flushSync();
}

describe('Select while closed', () => {
	it('renders no options until it opens, and none once it closes', () => {
		const { trigger, options } = render({ label: 'Pick', options: MANY });
		expect(options()).toBe(0);
		trigger.click();
		flushSync();
		expect(options()).toBe(5000);
		press(trigger, 'Escape');
		expect(options()).toBe(0);
	});

	it('still steps through options with the arrow keys while closed', () => {
		const { trigger, options } = render({ label: 'Pick', options: MANY, value: 'v0' });
		press(trigger, 'ArrowDown');
		expect(trigger.textContent).toContain('Option 1');
		expect(options()).toBe(0);
	});

	it('keeps the options while the close transition runs', async () => {
		const { target, trigger, options } = render({
			label: 'Pick',
			options: MANY.slice(0, 3),
		});
		const panel = target.querySelector<HTMLElement>('[role="listbox"]')!;
		let finish!: () => void;
		const finished = new Promise<void>((resolve) => (finish = resolve));
		trigger.click();
		flushSync();
		panel.getAnimations = () => [{ finished } as unknown as Animation];
		press(trigger, 'Escape');
		expect(options()).toBe(3);
		finish();
		await finished;
		await Promise.resolve();
		flushSync();
		expect(options()).toBe(0);
	});
});
