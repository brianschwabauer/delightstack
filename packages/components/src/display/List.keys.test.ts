// @vitest-environment happy-dom

/**
 * A List used as a menu or picker moves focus between its rows with the arrow
 * keys (and Home/End), skipping disabled rows, while a list of plain text rows
 * and keys pressed elsewhere are left alone.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ListHarness from './ListHarness.test.svelte';

let mounted: ReturnType<typeof mount>[] = [];
afterEach(() => {
	for (const component of mounted) unmount(component);
	mounted = [];
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown> = {}) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(ListHarness, { target, props }));
	flushSync();
	return target;
}

function press(key: string) {
	const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
	(document.activeElement ?? document.body).dispatchEvent(event);
	return event;
}

const focused = () => document.activeElement?.textContent?.trim();

describe('List arrow keys', () => {
	it('moves focus down and up between rows, skipping disabled ones, and wraps', () => {
		const target = render();
		target.querySelector('button')!.focus();
		expect(focused()).toBe('One');
		expect(press('ArrowDown').defaultPrevented).toBe(true);
		expect(focused()).toBe('Three');
		press('ArrowDown');
		expect(focused()).toBe('Four');
		press('ArrowDown');
		expect(focused()).toBe('One');
		press('ArrowUp');
		expect(focused()).toBe('Four');
	});

	it('jumps to the ends with Home and End', () => {
		const target = render();
		target.querySelector('button')!.focus();
		press('End');
		expect(focused()).toBe('Four');
		press('Home');
		expect(focused()).toBe('One');
	});

	it('moves between checkbox rows', () => {
		const target = render({ type: 'checkbox' });
		const inputs = target.querySelectorAll('li > label > input');
		(inputs[0] as HTMLElement).focus();
		press('ArrowDown');
		// The second row is disabled
		expect(document.activeElement).toBe(inputs[2]);
	});

	it('leaves keys alone outside the rows and in a text list', () => {
		const target = render();
		(target.querySelector('input[aria-label="Outside"]') as HTMLElement).focus();
		expect(press('ArrowDown').defaultPrevented).toBe(false);

		const text = render({ type: 'text' });
		expect(text.querySelector('button')).toBeNull();
	});

	it('ignores modified arrows', () => {
		const target = render();
		target.querySelector('button')!.focus();
		const event = new KeyboardEvent('keydown', {
			key: 'ArrowDown',
			shiftKey: true,
			bubbles: true,
			cancelable: true,
		});
		document.activeElement!.dispatchEvent(event);
		expect(event.defaultPrevented).toBe(false);
		expect(focused()).toBe('One');
	});
});

describe('List id', () => {
	it('is set on the list element', () => {
		const target = render({ id: 'people' });
		expect(target.querySelector('ul')!.id).toBe('people');
	});
});
