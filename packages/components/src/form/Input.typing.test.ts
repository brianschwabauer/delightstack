// @vitest-environment happy-dom

/**
 * Typing into masked fields and chip drafts, key by key, the way the browser
 * sends it: a `beforeinput`, the edit, then an `input`.
 *
 * A mask shows each typed key once, wherever the caret is. A chip draft ends
 * at a comma read from the text being inserted (Android reports the key to
 * keydown as "Unidentified"), and the field asks the keyboard for an Enter key
 * rather than "Next".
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

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(Input, { target, props });
	teardown = () => unmount(instance);
	flushSync();
	const field = target.querySelector('input')!;
	field.focus();
	return field;
}

/** Inserts `text` at the caret (or over the selection), as typing or pasting does. */
function insert(
	field: HTMLInputElement,
	text: string,
	input_type = 'insertText',
	composing = false,
) {
	const start = field.selectionStart ?? field.value.length;
	const end = field.selectionEnd ?? start;
	const data = input_type === 'insertFromPaste' ? null : text;
	const init = { data, inputType: input_type, isComposing: composing, bubbles: true };
	if (
		!field.dispatchEvent(new InputEvent('beforeinput', { ...init, cancelable: true }))
	) {
		flushSync();
		return;
	}
	field.value = field.value.slice(0, start) + text + field.value.slice(end);
	field.setSelectionRange(start + text.length, start + text.length);
	field.dispatchEvent(new InputEvent('input', init));
	flushSync();
}

function type(field: HTMLInputElement, keys: string) {
	for (const key of keys) insert(field, key);
}

function backspace(field: HTMLInputElement) {
	const caret = field.selectionStart ?? field.value.length;
	field.value = field.value.slice(0, caret - 1) + field.value.slice(caret);
	field.setSelectionRange(caret - 1, caret - 1);
	field.dispatchEvent(
		new InputEvent('input', { inputType: 'deleteContentBackward', bubbles: true }),
	);
	flushSync();
}

function press(field: HTMLInputElement, key: string, key_code?: number) {
	field.dispatchEvent(
		new KeyboardEvent('keydown', {
			key,
			keyCode: key_code,
			bubbles: true,
			cancelable: true,
		}),
	);
	flushSync();
}

const PHONE = '(###) ###-####';

describe('masked typing', () => {
	it('shows each typed key once', () => {
		const field = render({ label: 'Phone', mask: PHONE });
		type(field, '55');
		expect(field.value).toBe('(55');
		type(field, '51');
		expect(field.value).toBe('(555) 1');
		type(field, '234567');
		expect(field.value).toBe('(555) 123-4567');
	});

	it('doubles nothing when the mask starts with a slot', () => {
		const field = render({ label: 'Card', mask: '#### ####' });
		type(field, '12345');
		expect(field.value).toBe('1234 5');
	});

	it('keeps the caret after a key typed mid-number', () => {
		const field = render({ label: 'Phone', mask: PHONE });
		type(field, '5551234567');
		field.setSelectionRange(4, 4);
		insert(field, '9');
		expect(field.value).toBe('(555) 912-3456');
		expect(field.selectionStart).toBe(7);
		insert(field, '8');
		expect(field.value).toBe('(555) 981-2345');
	});

	it('removes a typed digit on Backspace', () => {
		const field = render({ label: 'Phone', mask: PHONE });
		type(field, '5551');
		expect(field.value).toBe('(555) 1');
		backspace(field);
		expect(field.value).toBe('(555');
		backspace(field);
		expect(field.value).toBe('(55');
	});

	it('removes the digit before a literal that Backspace took', () => {
		const field = render({ label: 'Phone', mask: PHONE });
		type(field, '5551');
		field.setSelectionRange(6, 6);
		backspace(field);
		expect(field.value).toBe('(551');
		expect(field.selectionStart).toBe(3);
	});

	it('takes no letter where the mask wants a digit', () => {
		const field = render({ label: 'Phone', mask: PHONE });
		type(field, '555a');
		expect(field.value).toBe('(555) ');
		type(field, '1');
		expect(field.value).toBe('(555) 1');
	});

	it('reports the masked value', () => {
		const oninput = vi.fn();
		const field = render({ label: 'Phone', mask: PHONE, oninput });
		type(field, '55');
		expect(oninput).toHaveBeenLastCalledWith({ value: '(55' });
	});
});

describe('chip drafts', () => {
	const chips = (field: HTMLInputElement) =>
		Array.from(
			field.closest('.chips')!.querySelectorAll('.chip-text'),
			(c) => c.textContent,
		);

	it('asks the keyboard for an Enter key, not "Next"', () => {
		const field = render({ label: 'Tags', multiple: true });
		expect(field.getAttribute('enterkeyhint')).toBe('enter');
	});

	it('ends a chip at a typed comma', () => {
		const field = render({ label: 'Tags', multiple: true });
		type(field, 'alpha,');
		expect(chips(field)).toEqual(['alpha']);
		expect(field.value).toBe('');
		type(field, 'beta');
		press(field, 'Enter');
		expect(chips(field)).toEqual(['alpha', 'beta']);
	});

	it('ends a chip at a comma whose keydown says "Unidentified"', () => {
		const field = render({ label: 'Tags', multiple: true });
		type(field, 'alpha');
		press(field, 'Unidentified', 229);
		// Android's beforeinput can't always be cancelled: the comma lands in the field
		field.value += ',';
		field.dispatchEvent(
			new InputEvent('input', { data: ',', inputType: 'insertText', bubbles: true }),
		);
		flushSync();
		expect(chips(field)).toEqual(['alpha']);
		expect(field.value).toBe('');
	});

	it('ends a chip at the full-width comma of Chinese and Japanese keyboards', () => {
		const field = render({ label: 'Tags', multiple: true });
		insert(field, '标签');
		insert(field, '\uFF0C');
		expect(chips(field)).toEqual(['标签']);
		expect(field.value).toBe('');
	});

	it('turns the draft into a chip when the field loses focus', () => {
		const onchange = vi.fn();
		const field = render({ label: 'Tags', multiple: true, onchange });
		type(field, 'alpha');
		field.dispatchEvent(new FocusEvent('blur'));
		flushSync();
		expect(chips(field)).toEqual(['alpha']);
		expect(field.value).toBe('');
		expect(onchange).toHaveBeenLastCalledWith({ value: ['alpha'] });
	});

	it('makes a chip of each piece of a pasted list', () => {
		const field = render({ label: 'Tags', multiple: true });
		insert(field, 'red, green,blue', 'insertFromPaste');
		expect(chips(field)).toEqual(['red', 'green']);
		expect(field.value).toBe('blue');
	});

	it('waits for a composition to end before reading its comma', () => {
		const field = render({ label: 'Tags', multiple: true });
		insert(field, 'tag,', 'insertCompositionText', true);
		expect(chips(field)).toEqual([]);
		field.dispatchEvent(
			new CompositionEvent('compositionend', { data: 'tag,', bubbles: true }),
		);
		flushSync();
		expect(chips(field)).toEqual(['tag']);
		expect(field.value).toBe('');
	});

	it('leaves an Enter that confirms an IME composition to the IME', () => {
		const field = render({ label: 'Tags', multiple: true });
		type(field, 'ka');
		press(field, 'Enter', 229);
		expect(chips(field)).toEqual([]);
		press(field, 'Enter', 13);
		expect(chips(field)).toEqual(['ka']);
	});

	it('masks the draft once per key', () => {
		const field = render({ label: 'Codes', multiple: true, mask: '##-##' });
		type(field, '123');
		expect(field.value).toBe('12-3');
		press(field, 'Enter');
		expect(chips(field)).toEqual(['12-3']);
	});
});

describe('the password meter and suggestions', () => {
	it('reads "Weak" for a password too weak to score', () => {
		const field = render({ type: 'password', strength_indicator: true, value: 'abc' });
		const meter = field.closest('.input')!.parentElement!;
		expect(meter.querySelector('.strength-label')!.textContent).toBe('Weak');
		expect(meter.querySelectorAll('.strength-segment.active')).toHaveLength(0);
	});

	it('brings back suggestions closed with Escape on ArrowDown', () => {
		const field = render({
			label: 'City',
			options: [
				{ value: 'Oslo', label: 'Oslo' },
				{ value: 'Rome', label: 'Rome' },
			],
		});
		field.dispatchEvent(new FocusEvent('focus'));
		press(field, 'ArrowDown');
		flushSync();
		expect(field.getAttribute('aria-expanded')).toBe('true');
		press(field, 'Escape');
		flushSync();
		expect(field.getAttribute('aria-expanded')).toBe('false');
		press(field, 'ArrowDown');
		flushSync();
		expect(field.getAttribute('aria-expanded')).toBe('true');
	});
});
