// @vitest-environment happy-dom

/**
 * What apps reached for and Input did not offer: its element, focus on mount,
 * and the key and focus events.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Input from './Input.svelte';
import InputBound from './InputBound.test.svelte';

let teardown: (() => void) | undefined;
afterEach(() => {
	teardown?.();
	teardown = undefined;
	document.body.innerHTML = '';
});

function target() {
	const element = document.createElement('div');
	document.body.append(element);
	return element;
}

function render(props: Record<string, unknown>) {
	const host = target();
	const component = mount(Input, { target: host, props: { label: 'Name', ...props } });
	teardown = () => unmount(component);
	flushSync();
	return host;
}

const key = (field: Element, type: 'keydown' | 'keyup', name: string) =>
	field.dispatchEvent(
		new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true }),
	);

describe('Input element and events', () => {
	it('binds the field element, for a textarea too', () => {
		for (const [props, tag] of [
			[{}, 'INPUT'],
			[{ type: 'textarea' }, 'TEXTAREA'],
			[{ multiple: true }, 'INPUT'],
		] as const) {
			const component = mount(InputBound, { target: target(), props: { props } });
			flushSync();
			expect(component.getElement()?.tagName).toBe(tag);
			unmount(component);
		}
	});

	it('focuses the field on mount with autofocus', () => {
		const host = render({ autofocus: true });
		expect(document.activeElement).toBe(host.querySelector('input'));
	});

	it('hands key events over after its own handling', () => {
		const seen: string[] = [];
		const host = render({
			options: [{ value: 'a', label: 'Apple' }],
			onkeydown: (e: KeyboardEvent) => seen.push(`${e.key}:${e.defaultPrevented}`),
			onkeyup: (e: KeyboardEvent) => seen.push(`up:${e.key}`),
		});
		const field = host.querySelector('input')!;
		field.focus();
		flushSync();
		key(field, 'keydown', 'ArrowDown'); // the open suggestion list takes it
		key(field, 'keydown', 'x');
		key(field, 'keyup', 'x');
		expect(seen).toEqual(['ArrowDown:true', 'x:false', 'up:x']);
	});

	it('hands key events over from a chip field and a textarea', () => {
		for (const props of [{ multiple: true }, { type: 'textarea' }]) {
			const keys: string[] = [];
			const host = render({
				...props,
				onkeydown: (e: KeyboardEvent) => keys.push(e.key),
			});
			key(host.querySelector('input, textarea')!, 'keydown', 'q');
			expect(keys).toEqual(['q']);
			teardown?.();
		}
		teardown = undefined;
	});

	it('passes the focus events', () => {
		const events: string[] = [];
		const host = render({
			onfocus: (e: FocusEvent) => events.push(e.type),
			onblur: (e: FocusEvent) => events.push(e.type),
		});
		const field = host.querySelector('input')!;
		field.focus();
		field.blur();
		expect(events).toEqual(['focus', 'blur']);
	});
});
