// @vitest-environment happy-dom

/**
 * Autocomplete emphasises the typed text inside each suggestion. Suggestion
 * labels are often server data, so the emphasis must be built from text
 * nodes: a label that contains markup has to show up as that literal text.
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

describe('Input autocomplete highlighting', () => {
	it('renders a label containing markup as text, with the match in <strong>', () => {
		const label = '<img src=x onerror="alert(1)">ap';
		const target = render({
			label: 'Fruit',
			value: 'ap',
			options: [{ value: 'x', label }],
		});

		const option = target.querySelector('.option-label');
		expect(option).not.toBeNull();
		expect(option!.querySelector('img')).toBeNull();
		expect(option!.textContent).toBe(label);
		expect(option!.querySelector('strong')?.textContent).toBe('ap');
	});

	it('emphasises the first case-insensitive match only', () => {
		const target = render({
			label: 'Fruit',
			value: 'AN',
			options: [{ value: 'banana', label: 'Banana' }],
		});

		const option = target.querySelector('.option-label')!;
		expect(option.textContent).toBe('Banana');
		const strong = option.querySelectorAll('strong');
		expect(strong).toHaveLength(1);
		expect(strong[0].textContent).toBe('an');
	});
});
