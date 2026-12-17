// @vitest-environment happy-dom

/**
 * With `action`, a valid submit goes to the action: dispatched again so the browser,
 * or `use:enhance` listening on the form, takes it with the pressed button. An
 * invalid one never reaches `enhance`, and a form action's `fail()` errors show in
 * the fields.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Harness from './FormAction.test.svelte';

let component: Record<string, unknown> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

const settle = async () => {
	for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
	flushSync();
};

type Props = {
	errors?: Record<string, string>;
	onenhancedsubmit: (event: SubmitEvent) => void;
	onsubmit?: () => void;
};

function render(props: Props) {
	const target = document.createElement('div');
	document.body.append(target);
	const state = $state(props);
	component = mount(Harness, { target, props: state });
	flushSync();
	const form = target.querySelector('form')!;
	const input = target.querySelector<HTMLInputElement>('input[name="title"]')!;
	const button = target.querySelector<HTMLButtonElement>('button[type="submit"]')!;
	return { target, form, input, button, state };
}

function recordSubmits() {
	const submits: Array<{ data: Record<string, string>; submitter: string | null }> = [];
	const onenhancedsubmit = vi.fn((event: SubmitEvent) => {
		// What enhance does: take over the submit and read the form's data
		event.preventDefault();
		const form = event.currentTarget as HTMLFormElement;
		// (happy-dom's FormData refuses a submitter, so its name/value is added here)
		const data = new FormData(form);
		const submitter = event.submitter as HTMLButtonElement | null;
		if (submitter?.name) data.append(submitter.name, submitter.value);
		const fields: Record<string, string> = {};
		data.forEach((value, key) => {
			fields[key] = String(value);
		});
		submits.push({ data: fields, submitter: submitter?.value ?? null });
	});
	return { submits, onenhancedsubmit };
}

describe('Form with an action', () => {
	it('renders the action and posts by default', () => {
		const { form } = render(recordSubmits());
		expect(form.getAttribute('action')).toBe('?/save');
		expect(form.getAttribute('method')).toBe('post');
	});

	it('holds an invalid submit back from enhance and shows the error', async () => {
		const { submits, onenhancedsubmit } = recordSubmits();
		const onsubmit = vi.fn();
		const { button, target } = render({ onenhancedsubmit, onsubmit });
		button.click();
		await settle();
		expect(onenhancedsubmit).not.toHaveBeenCalled();
		expect(submits).toHaveLength(0);
		expect(target.querySelector('[aria-invalid="true"]')).not.toBeNull();
		expect(target.textContent).toContain('Add a title');
		expect(onsubmit).not.toHaveBeenCalled();
	});

	it('passes a valid submit to enhance once, with the pressed button', async () => {
		const { submits, onenhancedsubmit } = recordSubmits();
		const onsubmit = vi.fn();
		const { button, input } = render({ onenhancedsubmit, onsubmit });
		input.value = 'Launch notes';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		button.click();
		await settle();
		expect(submits).toEqual([
			{ data: { title: 'Launch notes', intent: 'publish' }, submitter: 'publish' },
		]);
		expect(onsubmit).not.toHaveBeenCalled();
	});

	it('shows the errors a form action returns, and each new set replaces them', async () => {
		const { target, state } = render({
			...recordSubmits(),
			errors: { title: 'That title is taken' },
		});
		await settle();
		expect(target.textContent).toContain('That title is taken');

		state.errors = { title: 'Too long' };
		await settle();
		expect(target.textContent).toContain('Too long');
		expect(target.textContent).not.toContain('That title is taken');

		state.errors = {};
		await settle();
		expect(target.textContent).not.toContain('Too long');
	});
});
