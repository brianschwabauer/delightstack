// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tooltip } from './tooltip.attachment.svelte.js';

const cleanups: (() => void)[] = [];

function attach(host: HTMLElement, message: string) {
	document.body.appendChild(host);
	const cleanup = tooltip(message)(host);
	if (cleanup) cleanups.push(cleanup);
	return cleanup;
}

function button(text = '') {
	const el = document.createElement('button');
	el.textContent = text;
	return el;
}

function tooltipElement() {
	return document.querySelector<HTMLElement>('#tooltips [role="tooltip"]');
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
	// Let the shared warm/cool group timers run out so tests don't leak state
	vi.runAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

describe('tooltip keyboard focus', () => {
	it('shows on keyboard focus and describes the host', () => {
		const host = button('Save');
		attach(host, 'Save the file');
		host.focus();
		const el = tooltipElement();
		expect(el).not.toBeNull();
		expect(el!.textContent).toBe('Save the file');
		expect(host.getAttribute('aria-describedby')).toBe(el!.id);
		vi.advanceTimersByTime(500);
		expect(el!.style.opacity).toBe('1');
	});

	it('does not show when focus is not focus-visible (a mouse click)', () => {
		const host = button('Save');
		attach(host, 'Save the file');
		const matches = Element.prototype.matches;
		vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
			this: Element,
			selector: string,
		) {
			if (selector === ':focus-visible') return false;
			return matches.call(this, selector);
		});
		host.focus();
		vi.advanceTimersByTime(500);
		expect(tooltipElement()).toBeNull();
	});

	it('shows when focus lands on a control inside a wrapper host', () => {
		const host = document.createElement('label');
		host.textContent = 'Name';
		const input = document.createElement('input');
		host.appendChild(input);
		attach(host, 'Your full name');
		input.focus();
		vi.advanceTimersByTime(500);
		expect(tooltipElement()?.style.opacity).toBe('1');
	});

	it('hides on blur', () => {
		const host = button('Save');
		attach(host, 'Save the file');
		host.focus();
		vi.advanceTimersByTime(500);
		host.blur();
		vi.advanceTimersByTime(500);
		expect(tooltipElement()?.style.opacity).toBe('0');
	});

	it('hides on Escape', () => {
		const host = button('Save');
		attach(host, 'Save the file');
		host.focus();
		vi.advanceTimersByTime(500);
		host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		expect(tooltipElement()?.style.opacity).toBe('0');
	});

	it('cancels a pending show on Escape', () => {
		const host = button('Save');
		attach(host, 'Save the file');
		host.focus();
		host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		vi.advanceTimersByTime(500);
		expect(tooltipElement()?.style.opacity).toBe('0');
	});
});

describe('tooltip accessible name', () => {
	it('names a host that has no name of its own and restores it on cleanup', () => {
		const host = button();
		host.innerHTML = '<svg aria-hidden="true"></svg>';
		const cleanup = attach(host, 'Delete');
		expect(host.getAttribute('aria-label')).toBe('Delete');
		host.focus();
		expect(host.hasAttribute('aria-describedby')).toBe(false);
		cleanup?.();
		expect(host.hasAttribute('aria-label')).toBe(false);
	});

	it('describes a host that already has an aria-label', () => {
		const host = button();
		host.setAttribute('aria-label', 'Delete');
		const cleanup = attach(host, 'Removes it for everyone');
		host.focus();
		expect(host.getAttribute('aria-label')).toBe('Delete');
		expect(host.getAttribute('aria-describedby')).toBe(tooltipElement()!.id);
		cleanup?.();
		expect(host.getAttribute('aria-label')).toBe('Delete');
		expect(host.hasAttribute('aria-describedby')).toBe(false);
	});

	it('describes a host named by aria-labelledby', () => {
		const host = button();
		host.setAttribute('aria-labelledby', 'some-label');
		attach(host, 'More detail');
		expect(host.hasAttribute('aria-label')).toBe(false);
	});

	it('keeps an existing aria-describedby alongside the tooltip', () => {
		const host = button('Save');
		host.setAttribute('aria-describedby', 'hint');
		const cleanup = attach(host, 'Save the file');
		host.focus();
		expect(host.getAttribute('aria-describedby')).toBe(`hint ${tooltipElement()!.id}`);
		cleanup?.();
		expect(host.getAttribute('aria-describedby')).toBe('hint');
	});

	it('sets aria-describedby on pointer hover too', () => {
		const host = button('Save');
		attach(host, 'Save the file');
		host.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
		expect(host.getAttribute('aria-describedby')).toBe(tooltipElement()!.id);
	});

	it('only describes the host while the tooltip is shown', () => {
		const host = button('Save');
		host.setAttribute('aria-describedby', 'hint');
		attach(host, 'Save the file');
		expect(host.getAttribute('aria-describedby')).toBe('hint');
		host.focus();
		vi.advanceTimersByTime(500);
		expect(host.getAttribute('aria-describedby')).toBe(`hint ${tooltipElement()!.id}`);
		host.blur();
		vi.advanceTimersByTime(500);
		expect(host.getAttribute('aria-describedby')).toBe('hint');
	});

	it('removes the description when Escape hides the tooltip', () => {
		const host = button('Save');
		attach(host, 'Save the file');
		host.focus();
		vi.advanceTimersByTime(500);
		host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		expect(host.hasAttribute('aria-describedby')).toBe(false);
	});

	it('does not rename a labelled input', () => {
		const label = document.createElement('label');
		label.htmlFor = 'email';
		label.textContent = 'Email';
		document.body.appendChild(label);
		const input = document.createElement('input');
		input.id = 'email';
		const cleanup = attach(input, 'We never share it');
		expect(input.hasAttribute('aria-label')).toBe(false);
		input.focus();
		expect(input.hasAttribute('aria-label')).toBe(false);
		expect(input.getAttribute('aria-describedby')).toBe(tooltipElement()!.id);
		cleanup?.();
		expect(input.hasAttribute('aria-describedby')).toBe(false);
	});

	it('never names a role-less wrapper', () => {
		const host = document.createElement('div');
		host.innerHTML = '<svg aria-hidden="true"></svg>';
		attach(host, 'Status');
		expect(host.hasAttribute('aria-label')).toBe(false);
	});

	it('names an unnamed role="button" element', () => {
		const host = document.createElement('div');
		host.setAttribute('role', 'button');
		host.tabIndex = 0;
		attach(host, 'Close');
		expect(host.getAttribute('aria-label')).toBe('Close');
	});

	it('names an unnamed link but not one with an image alt', () => {
		const link = document.createElement('a');
		link.href = '#';
		attach(link, 'Home');
		expect(link.getAttribute('aria-label')).toBe('Home');

		const image_link = document.createElement('a');
		image_link.href = '#';
		image_link.innerHTML = '<img alt="Logo" src="">';
		attach(image_link, 'Home');
		expect(image_link.hasAttribute('aria-label')).toBe(false);
	});

	it('does not name a button that has a title or a titled svg', () => {
		const titled = button();
		titled.title = 'Delete';
		attach(titled, 'Remove it');
		expect(titled.hasAttribute('aria-label')).toBe(false);

		const svg_titled = button();
		svg_titled.innerHTML = '<svg><title>Delete</title></svg>';
		attach(svg_titled, 'Remove it');
		expect(svg_titled.hasAttribute('aria-label')).toBe(false);

		const svg_labelled = button();
		svg_labelled.innerHTML = '<svg aria-label="Delete"></svg>';
		attach(svg_labelled, 'Remove it');
		expect(svg_labelled.hasAttribute('aria-label')).toBe(false);
	});

	it('describes the single control inside a role-less wrapper', () => {
		const host = document.createElement('div');
		const inner = button('Save');
		host.appendChild(inner);
		const cleanup = attach(host, 'Save the file');
		inner.focus();
		expect(host.hasAttribute('aria-describedby')).toBe(false);
		expect(host.hasAttribute('aria-label')).toBe(false);
		expect(inner.getAttribute('aria-describedby')).toBe(tooltipElement()!.id);
		cleanup?.();
		expect(inner.hasAttribute('aria-describedby')).toBe(false);
	});

	it('ignores aria-hidden controls when looking for the single control', () => {
		const host = document.createElement('div');
		host.innerHTML =
			'<input type="radio" tabindex="-1" aria-hidden="true"><div role="radio" tabindex="0">A</div>';
		attach(host, 'Pick A');
		const radio = host.querySelector<HTMLElement>('[role="radio"]')!;
		radio.focus();
		expect(radio.getAttribute('aria-describedby')).toBe(tooltipElement()!.id);
		expect(host.hasAttribute('aria-describedby')).toBe(false);
	});

	it('describes the wrapper itself when it holds several controls', () => {
		const host = document.createElement('div');
		host.append(button('Save'), button('More'));
		attach(host, 'Save options');
		host.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
		expect(host.getAttribute('aria-describedby')).toBe(tooltipElement()!.id);
	});

	it('does not repeat a name the control already has as its description', () => {
		const host = document.createElement('div');
		const inner = button();
		inner.setAttribute('aria-label', 'Delete');
		host.appendChild(inner);
		attach(host, 'Delete');
		inner.focus();
		expect(inner.hasAttribute('aria-describedby')).toBe(false);
	});
});

describe('tooltip message change', () => {
	/** Svelte re-runs an attachment for a new message: the old run's cleanup, then the new run */
	function rerun(host: HTMLElement, message: string) {
		cleanups.pop()?.();
		attach(host, message);
	}

	it('keeps a shown tooltip on screen with the new text', () => {
		const host = button('Save');
		attach(host, 'Save the file');
		host.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
		vi.advanceTimersByTime(500);
		expect(tooltipElement()?.style.opacity).toBe('1');
		rerun(host, 'Saved');
		const el = tooltipElement();
		expect(el?.textContent).toBe('Saved');
		expect(el?.style.opacity).toBe('1');
		expect(host.getAttribute('aria-describedby')).toBe(el!.id);
		// It still hides when the pointer leaves
		host.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
		vi.advanceTimersByTime(500);
		expect(tooltipElement()?.style.opacity).toBe('0');
	});

	it('finishes a pending show with the new text', () => {
		const host = button('Save');
		attach(host, 'Save the file');
		host.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
		vi.advanceTimersByTime(100);
		rerun(host, 'Saved');
		vi.advanceTimersByTime(500);
		expect(tooltipElement()?.textContent).toBe('Saved');
		expect(tooltipElement()?.style.opacity).toBe('1');
	});

	it('does not come back for a tooltip that was leaving', () => {
		const host = button('Save');
		attach(host, 'Save the file');
		host.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
		vi.advanceTimersByTime(500);
		host.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
		rerun(host, 'Saved');
		vi.advanceTimersByTime(500);
		expect(tooltipElement()).toBeNull();
	});

	it('does not show on a later run once the old one is long gone', () => {
		const host = button('Save');
		attach(host, 'Save the file');
		host.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
		vi.advanceTimersByTime(500);
		cleanups.pop()?.();
		vi.advanceTimersByTime(10);
		attach(host, 'Saved');
		expect(tooltipElement()).toBeNull();
	});
});
