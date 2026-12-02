import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	plugins: [sveltekit()],
	test: {
		// Source only. `svelte-package` copies `src` into `.svelte-kit/__package__`
		// and `dist`, so the default glob would collect stale compiled copies of
		// every test and run each of them a second time.
		include: ['src/**/*.{test,spec}.{js,ts}'],
	},
});
