import { describe, expect, it } from 'vitest';
import { isRedirect } from '@sveltejs/kit';
import { createAuthGuards } from './guards.js';

// With SvelteKit's own `redirect`, which throws a plain error for an address on another
// domain unless it is told that's allowed
describe('createAuthGuards with a sign-in page on another domain', () => {
	const guards = createAuthGuards({ permissions: ['org:read'] as const });
	const event = {
		locals: { session: null },
		url: new URL('https://app.example.test/dashboard'),
	} as unknown as Parameters<ReturnType<typeof guards.requireAuth>>[0];

	it('redirects there', async () => {
		const load = guards.requireAuth(() => ({}), {
			redirect_to: 'https://accounts.example.test/signin',
		});
		const thrown = await load(event).catch((error: unknown) => error);
		expect(isRedirect(thrown)).toBe(true);
		expect(thrown).toMatchObject({
			status: 302,
			location: 'https://accounts.example.test/signin?redirect=%2Fdashboard',
		});
	});
});
