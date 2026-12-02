// @vitest-environment happy-dom

/**
 * Typing in a searchable Select ranks the matches (a label that starts with the
 * query first), highlights the top one, and Enter picks it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Select from './Select.svelte';

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

const STATES = ['Alabama', 'Arkansas', 'Kansas', 'Kentucky'].map((label) => ({
	value: label.slice(0, 2).toUpperCase(),
	label,
}));

function open(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const component = mount(Select, { target, props });
	teardown = () => unmount(component);
	flushSync();
	const trigger = target.querySelector<HTMLElement>('[role="combobox"]')!;
	trigger.dispatchEvent(
		new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
	);
	flushSync();
	return target;
}

function search(target: HTMLElement, text: string) {
	const input = target.querySelector<HTMLInputElement>('.search input')!;
	input.value = text;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
	return input;
}

const labels = (target: HTMLElement) =>
	Array.from(target.querySelectorAll('[role="option"] .option-label')).map((el) =>
		el.textContent?.trim(),
	);

describe('Select search', () => {
	it('lists a label that starts with the query before one that contains it', () => {
		const target = open({ label: 'State', options: STATES, searchable: true });
		search(target, 'Kan');
		expect(labels(target)).toEqual(['Kansas', 'Arkansas']);
		const highlighted = target.querySelector('[role="option"].highlighted');
		expect(highlighted?.textContent).toContain('Kansas');
	});

	it('picks the top match on Enter', () => {
		let picked: unknown;
		const target = open({
			label: 'State',
			options: STATES,
			searchable: true,
			onchange: ({ value }: { value: unknown }) => (picked = value),
		});
		const input = search(target, 'kan');
		input.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
		);
		flushSync();
		expect(picked).toBe('KA');
	});
});
