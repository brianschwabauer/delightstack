// @vitest-environment happy-dom

/**
 * An Input takes free text, so suggestions that come back empty have nothing to
 * offer: the panel stays closed rather than opening on "No results", and Enter
 * reaches the form (or a keydown listener around the field) whenever no
 * suggestion is highlighted. The strength meter can take an outside verdict.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Input from './Input.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const component = mount(Input, { target, props });
	teardown = () => unmount(component);
	flushSync();
	return target;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function type(field: HTMLInputElement, text: string) {
	field.value = text;
	field.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
}

function enter(field: HTMLInputElement) {
	const event = new KeyboardEvent('keydown', {
		key: 'Enter',
		bubbles: true,
		cancelable: true,
	});
	field.dispatchEvent(event);
	flushSync();
	return event;
}

describe('Input autocomplete with nothing to suggest', () => {
	it('keeps the panel closed when onfilter finds nothing, and lets Enter through', async () => {
		const target = render({ label: 'Address', onfilter: async () => [] });
		const field = target.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		field.focus();
		field.dispatchEvent(new FocusEvent('focus'));
		flushSync();
		expect(field.getAttribute('aria-expanded')).toBe('false');

		type(field, '123 Nowhere Lane');
		await wait(350);
		flushSync();
		expect(field.getAttribute('aria-expanded')).toBe('false');
		expect(target.querySelector('[role="listbox"]')!.textContent).not.toContain(
			'No results',
		);
		expect(enter(field).defaultPrevented).toBe(false);
	});

	it('opens for results and Enter picks the highlighted one', async () => {
		let committed: unknown;
		const target = render({
			label: 'Address',
			onfilter: async (q: string) => [{ value: 'a', label: `${q} Street` }],
			onchange: ({ value }: { value: unknown }) => (committed = value),
		});
		const field = target.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		field.focus();
		field.dispatchEvent(new FocusEvent('focus'));
		type(field, 'Main');
		await wait(350);
		flushSync();
		expect(field.getAttribute('aria-expanded')).toBe('true');
		expect(enter(field).defaultPrevented).toBe(true);
		expect(committed).toBe('a');
	});

	it('closes when static options filter down to nothing', () => {
		const target = render({
			label: 'Fruit',
			options: [{ value: 'apple', label: 'Apple' }],
		});
		const field = target.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		field.focus();
		field.dispatchEvent(new FocusEvent('focus'));
		flushSync();
		expect(field.getAttribute('aria-expanded')).toBe('true');
		type(field, 'kiwi');
		expect(field.getAttribute('aria-expanded')).toBe('false');
		expect(enter(field).defaultPrevented).toBe(false);
	});
});

describe('Input strength meter', () => {
	it('scores the password itself by default', () => {
		const target = render({
			type: 'password',
			strength_indicator: true,
			value: 'Tr0ub4dor&3',
		});
		expect(target.querySelector('.strength-label')!.textContent).toBe('Very strong');
	});

	it('shows an outside verdict in place of its own score', () => {
		const target = render({
			type: 'password',
			strength_indicator: true,
			value: 'Tr0ub4dor&3',
			strength: { level: 1, label: 'Found in a data breach' },
		});
		expect(target.querySelector('.strength-label')!.textContent).toBe(
			'Found in a data breach',
		);
		expect(target.querySelectorAll('.strength-segment.active')).toHaveLength(1);
		expect(target.querySelector('.strength-meter')!.getAttribute('aria-label')).toBe(
			'Password strength: Found in a data breach',
		);
	});
});
