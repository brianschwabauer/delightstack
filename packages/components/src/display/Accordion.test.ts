// @vitest-environment happy-dom

/**
 * Items without a `value` used to default to `''`, the same as the container's
 * empty value, so every valueless item matched it and showed as open. Each now
 * falls back to its own id.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Accordion, { type AccordionContext } from './Accordion.svelte';
import AccordionNestedHarness from './AccordionNestedHarness.test.svelte';

let mounted: ReturnType<typeof mount>[] = [];
afterEach(() => {
	for (const component of mounted) unmount(component);
	mounted = [];
	document.body.innerHTML = '';
});

/** Stands in for a container whose value is `open` (single mode) */
function containerContext(open: { value: string }): AccordionContext {
	return {
		isOpen: (value) => open.value === value,
		toggle: (value) => {
			open.value = open.value === value ? '' : value;
		},
		disabled: false,
		dense: false,
		comfortable: false,
		filled: false,
		outline: false,
		separated: false,
	};
}

function mountItem(props: Record<string, unknown>, context: AccordionContext) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(
		mount(Accordion, { target, props, context: new Map([['accordion', context]]) }),
	);
	flushSync();
	return target.querySelector<HTMLElement>('.summary')!;
}

describe('AccordionItem without a value', () => {
	it('is closed while the container has nothing open', () => {
		const ctx = containerContext({ value: '' });
		const first = mountItem({ title: 'One' }, ctx);
		const second = mountItem({ title: 'Two' }, ctx);
		expect(first.getAttribute('aria-expanded')).toBe('false');
		expect(second.getAttribute('aria-expanded')).toBe('false');
	});

	it('toggles under its own id, not the empty string', () => {
		const open = { value: '' };
		const summary = mountItem({ title: 'One', id: 'item-one' }, containerContext(open));
		summary.click();
		expect(open.value).toBe('item-one');
	});

	it('still uses an explicit value when one is given', () => {
		const open = { value: '' };
		const summary = mountItem({ title: 'One', value: 'first' }, containerContext(open));
		summary.click();
		expect(open.value).toBe('first');
	});
});

describe('Accordion arrow keys', () => {
	it('step over a nested accordion inside a closed item', () => {
		const target = document.createElement('div');
		document.body.append(target);
		mounted.push(mount(AccordionNestedHarness, { target }));
		flushSync();
		const summary = (title: string) =>
			Array.from(target.querySelectorAll<HTMLElement>('.summary')).find(
				(el) => el.textContent?.trim() === title,
			)!;
		summary('Outer one').focus();
		summary('Outer one').dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
		);
		expect(document.activeElement).toBe(summary('Outer two'));
		summary('Outer two').dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
		);
		expect(document.activeElement).toBe(summary('Outer one'));
	});
});
