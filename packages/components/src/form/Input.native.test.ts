// @vitest-environment happy-dom

/**
 * Input against the browser's own machinery: keys an IME is composing with,
 * the keyboard a field asks for, a native `<form>` reset, and focus when a
 * picked file is removed.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Input from './Input.svelte';

// happy-dom has no Web Animations API, which the chips' transitions drive
beforeAll(() => {
	const proto = window.Element.prototype as unknown as Record<string, unknown>;
	if (typeof proto.getAnimations !== 'function') proto.getAnimations = () => [];
	if (typeof proto.animate !== 'function') {
		proto.animate = () => {
			const animation = {
				cancel() {},
				commitStyles() {},
				finish() {},
				pause() {},
				play() {},
				currentTime: 0,
				playState: 'finished',
				finished: Promise.resolve(),
				onfinish: null as null | (() => void),
			};
			setTimeout(() => animation.onfinish?.());
			return animation;
		};
	}
});

let teardown: (() => void) | undefined;

afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown>, in_form = false) {
	const target = document.createElement(in_form ? 'form' : 'div');
	document.body.appendChild(target);
	// Mounted inside the form, as in an app (a form as the mount target ran delegated handlers twice)
	const root = target.appendChild(document.createElement('div'));
	const instance = mount(Input, { target: root, props });
	teardown = () => unmount(instance);
	flushSync();
	return target;
}

const FRUIT = [
	{ value: 'apple', label: 'Apple' },
	{ value: 'banana', label: 'Banana' },
];

function key(field: Element, init: KeyboardEventInit) {
	field.dispatchEvent(
		new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
	);
	flushSync();
}

describe('Input with an IME', () => {
	it('leaves an Enter that confirms a composition to the IME', () => {
		const onchange = vi.fn();
		const target = render({ label: 'Fruit', options: FRUIT, onchange });
		const field = target.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		field.focus();
		field.dispatchEvent(new FocusEvent('focus'));
		flushSync();
		expect(field.getAttribute('aria-expanded')).toBe('true');

		key(field, { key: 'Enter', isComposing: true });
		// Safari sends the confirming Enter after compositionend, as keyCode 229
		key(field, { key: 'Enter', keyCode: 229 });
		expect(onchange).not.toHaveBeenCalled();
		expect(field.getAttribute('aria-expanded')).toBe('true');

		key(field, { key: 'Enter' });
		expect(onchange).toHaveBeenCalledWith({ value: 'apple' });
	});

	it('asks for an Enter key on a field with suggestions', () => {
		const target = render({ label: 'Fruit', options: FRUIT });
		expect(target.querySelector('input')!.getAttribute('enterkeyhint')).toBe('enter');
		teardown?.();
		const plain = render({ label: 'Name' });
		expect(plain.querySelector('input')!.hasAttribute('enterkeyhint')).toBe(false);
	});
});

describe('Input chip field', () => {
	it('turns off capitals, autocorrect and spellcheck, and describes its state', () => {
		const target = render({
			label: 'Tags',
			multiple: true,
			required: true,
			error: 'Add a tag',
		});
		const field = target.querySelector<HTMLInputElement>('input.chip-input')!;
		expect(field.getAttribute('autocapitalize')).toBe('off');
		expect(field.getAttribute('autocorrect')).toBe('off');
		expect(field.getAttribute('spellcheck')).toBe('false');
		expect(field.getAttribute('aria-invalid')).toBe('true');
		expect(field.getAttribute('aria-required')).toBe('true');
		const described = field.getAttribute('aria-describedby');
		expect(described).toBeTruthy();
		expect(document.getElementById(described!)?.textContent).toContain('Add a tag');
	});

	it('keeps the spellcheck and capitals the app asks for', () => {
		const target = render({
			label: 'Tags',
			multiple: true,
			spellcheck: true,
			autocapitalize: 'words',
		});
		const field = target.querySelector<HTMLInputElement>('input.chip-input')!;
		expect(field.getAttribute('spellcheck')).toBe('true');
		expect(field.getAttribute('autocapitalize')).toBe('words');
	});
});

describe('Input keyboard for masks', () => {
	it('brings up the number pad for a digits-only mask', () => {
		expect(
			render({ label: 'Phone', mask: '(###) ###-####' })
				.querySelector('input')!
				.getAttribute('inputmode'),
		).toBe('numeric');
		teardown?.();
		expect(
			render({ label: 'Plate', mask: 'AAA-###' })
				.querySelector('input')!
				.hasAttribute('inputmode'),
		).toBe(false);
		teardown?.();
		expect(
			render({ label: 'Phone', mask: '###-####', inputmode: 'tel' })
				.querySelector('input')!
				.getAttribute('inputmode'),
		).toBe('tel');
	});
});

describe('Input in a native form', () => {
	async function reset(form: HTMLFormElement) {
		form.reset();
		await new Promise((resolve) => setTimeout(resolve, 5));
		flushSync();
	}

	it('goes back to its starting value on reset', async () => {
		const form = render(
			{ label: 'Name', name: 'name', value: 'Ada' },
			true,
		) as HTMLFormElement;
		const field = form.querySelector<HTMLInputElement>('input[name="name"]')!;
		field.value = 'Ada Lovelace';
		field.dispatchEvent(new InputEvent('input', { bubbles: true }));
		flushSync();
		await reset(form);
		expect(field.value).toBe('Ada');
		expect(new FormData(form).get('name')).toBe('Ada');
		expect(form.querySelector('label')!.classList.contains('floated')).toBe(true);
	});

	it('empties a field that started empty', async () => {
		const form = render(
			{ label: 'Note', name: 'note', type: 'textarea' },
			true,
		) as HTMLFormElement;
		const field = form.querySelector('textarea')!;
		field.value = 'Hello';
		field.dispatchEvent(new InputEvent('input', { bubbles: true }));
		flushSync();
		expect(form.querySelector('label')!.classList.contains('floated')).toBe(true);
		await reset(form);
		expect(field.value).toBe('');
		expect(form.querySelector('label')!.classList.contains('floated')).toBe(false);
	});

	it('drops the chips added since and the draft on reset', async () => {
		const form = render(
			{ label: 'Tags', name: 'tags', multiple: true, value: ['one'] },
			true,
		) as HTMLFormElement;
		const field = form.querySelector<HTMLInputElement>('input.chip-input')!;
		field.focus();
		field.value = 'two';
		field.dispatchEvent(new InputEvent('input', { bubbles: true }));
		flushSync();
		key(field, { key: 'Enter' });
		field.value = 'thr';
		field.dispatchEvent(new InputEvent('input', { bubbles: true }));
		flushSync();
		expect(new FormData(form).getAll('tags')).toEqual(['one', 'two']);
		await reset(form);
		expect(new FormData(form).getAll('tags')).toEqual(['one']);
		expect(field.value).toBe('');
	});
});

describe('Input file list', () => {
	it('keeps focus in the field when a focused remove button goes away', async () => {
		const target = render({ label: 'Files', type: 'file', multiple: true });
		const native = target.querySelector<HTMLInputElement>('input[type="file"]')!;
		const files = [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')];
		let picked: unknown = files;
		Object.defineProperty(native, 'files', {
			configurable: true,
			get: () => picked,
			set: (list: unknown) => (picked = list),
		});
		native.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();

		let removes = target.querySelectorAll<HTMLButtonElement>('.file-item button');
		expect(removes).toHaveLength(2);
		removes[1].focus();
		removes[1].click();
		flushSync();
		removes = target.querySelectorAll<HTMLButtonElement>('.file-item button');
		expect(removes).toHaveLength(1);
		expect(document.activeElement).toBe(removes[0]);

		removes[0].click();
		flushSync();
		expect(target.querySelectorAll('.file-item')).toHaveLength(0);
		expect(document.activeElement).toBe(target.querySelector('button.file-trigger'));
	});
});
