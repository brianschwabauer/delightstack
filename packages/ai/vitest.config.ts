import { compileModule } from 'svelte/compiler';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	plugins: [
		// `.svelte.ts` modules use runes, which only the Svelte compiler
		// understands. Runs after Vite has stripped the TypeScript.
		{
			name: 'svelte-rune-modules',
			enforce: 'post',
			transform(code: string, id: string) {
				if (!/\.svelte\.[jt]s$/.test(id)) return;
				const { js } = compileModule(code, { filename: id, generate: 'client' });
				return { code: js.code, map: js.map };
			},
		},
	],
	test: {
		environment: 'node',
		// Source only: svelte-package copies `src` into `.svelte-kit/__package__`
		// and `dist`, which would otherwise run every test twice.
		include: ['src/**/*.test.ts'],
	},
});
