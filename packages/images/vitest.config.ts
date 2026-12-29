import { existsSync } from 'node:fs';
import { configDefaults, defineConfig } from 'vitest/config';

// These run the real container pipeline, and sharp lives only in the
// container's own dependency tree (container/node_modules), which a workspace
// install (CI included) doesn't create. Run them wherever the container's
// dependencies are installed; skip them elsewhere instead of failing to load.
const has_container_deps = existsSync(
	new URL('./container/node_modules/sharp', import.meta.url),
);

export default defineConfig({
	test: {
		exclude: [
			...configDefaults.exclude,
			// Source only: svelte-package copies `src` into `.svelte-kit/__package__`
			'.svelte-kit/**',
			...(has_container_deps ? [] : ['tests/exif.test.ts', 'tests/formats.test.ts']),
		],
	},
});
