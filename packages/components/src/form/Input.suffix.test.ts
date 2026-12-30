// @vitest-environment happy-dom

/**
 * A resting label spans the whole field, so in a narrow field its text ran
 * under the suffix ("Minutes" over "min"). The Input measures how far the
 * suffix sits from the field's end and widens the label's right shoulder by
 * that much while the label rests, so the text stops short of the suffix.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { compile } from 'svelte/compiler';
import Input from './Input.svelte';

// happy-dom has no layout: a 100px wrapper whose suffix starts 64px in, and an
// observer that reports as soon as it starts watching
Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
	configurable: true,
	get(this: HTMLElement) {
		return this.classList.contains('wrapper') ? 100 : 0;
	},
});
Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
	configurable: true,
	get(this: HTMLElement) {
		return this.classList.contains('suffix') ? 64 : 0;
	},
});
globalThis.ResizeObserver = class {
	#callback: ResizeObserverCallback;
	constructor(callback: ResizeObserverCallback) {
		this.#callback = callback;
	}
	observe(target: Element) {
		this.#callback(
			[{ target } as ResizeObserverEntry],
			this as unknown as ResizeObserver,
		);
	}
	unobserve() {}
	disconnect() {}
};

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	component = mount(Input, { target, props });
	flushSync();
	return target;
}

// (happy-dom's URL isn't one node:url takes, so the path is built from the file's)
const source = readFileSync(
	join(dirname(fileURLToPath(import.meta.url)), 'Input.svelte'),
	'utf8',
);
const css = compile(source, { css: 'external', filename: 'Input.svelte' }).css!.code;

describe('Input label beside a suffix', () => {
	it('gives the label how far the suffix sits from the field end', () => {
		const target = render({ label: 'Minutes', suffix: 'min' });
		const label = target.querySelector('label')!;
		expect(label.style.getPropertyValue('--_suffix-inset')).toBe('36px');
	});

	it('measures nothing without a suffix', () => {
		const target = render({ label: 'Minutes' });
		expect(target.querySelector('label')!.getAttribute('style')).toBeNull();
	});

	it('widens the resting right shoulder by that distance, and snaps it', () => {
		const rule = css.match(
			/\.input\.has-suffix[^{]* label[^{]*:not\(\.floated\)::after \{([^}]*)\}/,
		)?.[1];
		expect(rule).toMatch(/min-width: calc\(var\(--_suffix-inset, 0\.3em\) \+ 0\.2em\)/);
		expect(rule).toMatch(/transition: border-color/);
	});
});
