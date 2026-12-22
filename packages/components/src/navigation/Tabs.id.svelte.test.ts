// @vitest-environment happy-dom

/** A tab with an `id` is picked by it, so it stays picked when tabs come and go. */
import { afterEach, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Tabs, { type TabItem } from './Tabs.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	document.body.innerHTML = '';
});

const profile: TabItem = { id: 'profile', label: 'Profile' };
const billing: TabItem = { id: 'billing', label: 'Billing' };
const team: TabItem = { id: 'team', label: 'Team' };

const selected = () =>
	document.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim();

it('follows the id, not the position', () => {
	const props = $state({ tabs: [profile, team], tab: 'team' as string | number });
	component = mount(Tabs<string | number>, { target: document.body, props });
	flushSync();
	expect(selected()).toBe('Team');
	props.tabs = [profile, billing, team];
	flushSync();
	expect(selected()).toBe('Team');
	document.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1].click();
	flushSync();
	expect(selected()).toBe('Billing');
});
