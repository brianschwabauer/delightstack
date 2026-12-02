// @vitest-environment happy-dom

/**
 * A radio group is one Tab stop (the WAI-ARIA radio group pattern): the
 * checked radio, or the first enabled one when nothing is checked. The arrow
 * keys move between radios and select as they go.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import RadioGroupHarness from './RadioGroupHarness.test.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function render(props: { value?: string; first_disabled?: boolean }) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(RadioGroupHarness, { target, props });
	teardown = () => unmount(instance);
	flushSync();
	return target;
}

/** Each radio's label, in order, with its tabindex */
const tabStops = (target: HTMLElement) =>
	Array.from(target.querySelectorAll<HTMLElement>('[role="radio"]')).map((radio) => [
		radio.closest('.radio')?.textContent?.trim(),
		radio.tabIndex,
	]);

describe('RadioGroup roving tabindex', () => {
	it('makes the checked radio the only tab stop', () => {
		expect(tabStops(render({ value: 'b' }))).toEqual([
			['A', -1],
			['B', 0],
			['C', -1],
		]);
	});

	it('falls back to the first enabled radio when none is checked', () => {
		expect(tabStops(render({}))).toEqual([
			['A', 0],
			['B', -1],
			['C', -1],
		]);
		teardown?.();
		teardown = undefined;
		document.body.innerHTML = '';
		expect(tabStops(render({ first_disabled: true }))).toEqual([
			['A', -1],
			['B', 0],
			['C', -1],
		]);
	});

	it('moves focus and selection with the arrow keys, and the tab stop follows', () => {
		const target = render({ value: 'a' });
		const radios = Array.from(target.querySelectorAll<HTMLElement>('[role="radio"]'));
		radios[0].focus();

		radios[0].dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
		);
		flushSync();
		expect(document.activeElement).toBe(radios[1]);
		expect(radios[1].getAttribute('aria-checked')).toBe('true');
		expect(tabStops(target)).toEqual([
			['A', -1],
			['B', 0],
			['C', -1],
		]);

		radios[1].dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
		);
		flushSync();
		expect(document.activeElement).toBe(radios[0]);
		expect(radios[0].getAttribute('aria-checked')).toBe('true');

		// Wraps from the first radio to the last
		radios[0].dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
		);
		flushSync();
		expect(document.activeElement).toBe(radios[2]);
		expect(radios[2].getAttribute('aria-checked')).toBe('true');
	});
});
