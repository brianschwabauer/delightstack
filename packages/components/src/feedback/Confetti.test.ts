// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Confetti from './Confetti.svelte';
import ConfettiHarness from './ConfettiHarness.test.svelte';

afterEach(() => {
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

describe('Confetti', () => {
	// The effect that fires on `active` also read every option prop, so
	// changing one reran it: its cleanup stopped the cannon, and the rerun
	// didn't fire again because `active` hadn't changed.
	it('keeps a running cannon going when a prop changes', () => {
		const set_interval = vi.spyOn(window, 'setInterval');
		const clear_interval = vi.spyOn(window, 'clearInterval');
		let setCount: (count: number) => void = () => {};
		const target = document.createElement('div');
		document.body.appendChild(target);
		const harness = mount(ConfettiHarness, {
			target,
			props: { expose: (set_count: (count: number) => void) => (setCount = set_count) },
		});
		flushSync();
		expect(set_interval).toHaveBeenCalledTimes(1);
		const cannon = set_interval.mock.results[0].value;

		setCount(80);
		flushSync();
		expect(clear_interval).not.toHaveBeenCalledWith(cannon);

		unmount(harness);
		expect(clear_interval).toHaveBeenCalledWith(cannon);
	});

	// With reduced motion nothing plays, and fire() returned before scheduling
	// onend, so an app waiting on it to turn `active` off waited for good.
	it('ends at once under reduced motion', async () => {
		vi.spyOn(window, 'matchMedia').mockImplementation(
			(query: string) =>
				({ matches: query.includes('reduce'), media: query }) as MediaQueryList,
		);
		const onend = vi.fn();
		const target = document.createElement('div');
		document.body.appendChild(target);
		const confetti = mount(Confetti, { target, props: { active: true, onend } });
		flushSync();
		await vi.waitFor(() => expect(onend).toHaveBeenCalledTimes(1));
		expect(document.querySelector('canvas')).toBeNull();
		unmount(confetti);
	});
});
