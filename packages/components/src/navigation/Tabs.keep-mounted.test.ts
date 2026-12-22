// @vitest-environment happy-dom

/**
 * `keep_mounted` keeps a tab's panel alive once it has been shown, so a half-typed draft
 * survives a trip to another tab. Without it only the active panel exists.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import Tabs, { type TabItem } from './Tabs.svelte';

const mounted: Array<Record<string, unknown>> = [];
afterEach(() => {
	for (const instance of mounted.splice(0)) unmount(instance);
	document.body.innerHTML = '';
});

const panel = (name: string) =>
	createRawSnippet(() => ({ render: () => `<div><input name="${name}" /></div>` }));

const tabs: TabItem[] = [
	{ label: 'Profile', content: panel('profile') },
	{ label: 'Billing', content: panel('billing') },
	{ label: 'Team', content: panel('team') },
];

function render(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(Tabs<string | number>, { target, props: { tabs, ...props } }));
	flushSync();
	const tab = (label: string) =>
		Array.from(target.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
			(button) => button.textContent?.trim() === label,
		)!;
	const field = (name: string) =>
		target.querySelector<HTMLInputElement>(`input[name="${name}"]`);
	return { target, tab, field };
}

describe('Tabs keep_mounted', () => {
	it('keeps a shown panel, hidden and inert, while another tab is active', () => {
		const { target, tab, field } = render({ keep_mounted: true });
		const draft = field('profile')!;
		draft.value = 'half-typed';

		tab('Billing').click();
		flushSync();
		expect(field('profile')).toBe(draft);
		expect(draft.value).toBe('half-typed');
		const profile_panel = draft.closest<HTMLElement>('[role="tabpanel"]')!;
		expect(profile_panel.hidden).toBe(true);
		expect(profile_panel.hasAttribute('inert')).toBe(true);

		const billing_panel = field('billing')!.closest<HTMLElement>('[role="tabpanel"]')!;
		expect(billing_panel.hidden).toBe(false);
		expect(tab('Billing').getAttribute('aria-controls')).toBe(billing_panel.id);
		// A tab never opened has no panel yet
		expect(field('team')).toBeNull();
		expect(target.querySelectorAll('[role="tabpanel"]')).toHaveLength(2);

		tab('Profile').click();
		flushSync();
		expect(profile_panel.hidden).toBe(false);
		expect(profile_panel.hasAttribute('inert')).toBe(false);
	});

	it('points aria-controls only at panels that are rendered', () => {
		const { target, tab } = render({ keep_mounted: true });
		const ids = () =>
			Array.from(target.querySelectorAll('[role="tabpanel"]'), (el) => el.id);
		expect(ids()).toContain(tab('Profile').getAttribute('aria-controls'));
		expect(tab('Billing').hasAttribute('aria-controls')).toBe(false);
		expect(tab('Team').hasAttribute('aria-controls')).toBe(false);

		tab('Billing').click();
		flushSync();
		expect(ids()).toContain(tab('Billing').getAttribute('aria-controls'));
		// Shown once, so its panel stays mounted (hidden) and keeps the reference
		expect(ids()).toContain(tab('Profile').getAttribute('aria-controls'));
		expect(tab('Team').hasAttribute('aria-controls')).toBe(false);
	});

	it('mounts only the active panel by default', () => {
		const { tab, field } = render({});
		const draft = field('profile')!;
		tab('Billing').click();
		flushSync();
		expect(field('profile')).toBeNull();
		expect(draft.isConnected).toBe(false);
	});
});
