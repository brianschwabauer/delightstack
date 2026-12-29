import { describe, it, expect, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import {
	createWebsocketHandle,
	type WebsocketHandleOptions,
} from './websocket.handler.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface EventOverrides {
	pathname?: string;
	upgrade?: boolean;
	origin?: string;
	locals?: Record<string, unknown>;
}

/** Minimal fake RequestEvent — the handle only touches url, request, and locals */
function makeEvent(overrides: EventOverrides = {}): RequestEvent {
	const url = new URL(`https://example.com${overrides.pathname ?? '/api/websocket'}`);
	const headers = new Headers();
	if (overrides.upgrade !== false) headers.set('Upgrade', 'websocket');
	if (overrides.origin) headers.set('Origin', overrides.origin);
	return {
		url,
		request: { url: url.href, method: 'GET', headers },
		locals: overrides.locals ?? {},
	} as unknown as RequestEvent;
}

const auth_locals = {
	session: { id: 's1', exp: 1_900_000_000 },
	user: {
		id: 'u1',
		name: 'Ada',
		user_auth_id: 'auth1',
		user_session_id: 'sess1',
	},
	org_id: 'org1',
	org: { permissions: 7 },
};

function makeStub() {
	const fetch_mock = vi.fn(async () => new Response(null, { status: 200 }));
	return { stub: { fetch: fetch_mock as unknown as typeof fetch }, fetch_mock };
}

async function run(
	options: Partial<WebsocketHandleOptions>,
	event: RequestEvent,
): Promise<{ response: Response; resolve: ReturnType<typeof vi.fn> }> {
	const resolve = vi.fn(async () => new Response('resolved'));
	const handle = createWebsocketHandle({
		getWebsocket: () => undefined,
		...options,
	});
	const response = await handle({ event, resolve });
	return { response, resolve };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('createWebsocketHandle', () => {
	it('passes through requests for other paths', async () => {
		const { response, resolve } = await run({}, makeEvent({ pathname: '/api/other' }));
		expect(resolve).toHaveBeenCalledTimes(1);
		expect(await response.text()).toBe('resolved');
	});

	it('passes through authorized non-upgrade requests on the websocket path', async () => {
		const { response, resolve } = await run(
			{},
			makeEvent({ upgrade: false, locals: auth_locals }),
		);
		expect(resolve).toHaveBeenCalledTimes(1);
		expect(await response.text()).toBe('resolved');
	});

	it('answers an unauthorized non-upgrade request with 401, so a client can tell why its upgrade failed', async () => {
		const { response, resolve } = await run({}, makeEvent({ upgrade: false }));
		expect(resolve).not.toHaveBeenCalled();
		expect(response.status).toBe(401);
	});

	it('intercepts a custom path when configured', async () => {
		const { stub, fetch_mock } = makeStub();
		const { resolve } = await run(
			{
				path: '/ws',
				authorize: () => ({ meta: { user_id: 'u1' } }),
				getWebsocket: () => stub,
			},
			makeEvent({ pathname: '/ws' }),
		);
		expect(resolve).not.toHaveBeenCalled();
		expect(fetch_mock).toHaveBeenCalledTimes(1);
	});

	it('rejects with 401 when default authorize finds incomplete auth locals', async () => {
		const { response } = await run(
			{},
			makeEvent({ locals: { ...auth_locals, user: null } }),
		);
		expect(response.status).toBe(401);
	});

	it('rejects with 401 when a custom authorize returns undefined', async () => {
		const { response } = await run(
			{ authorize: () => undefined },
			makeEvent({ locals: auth_locals }),
		);
		expect(response.status).toBe(401);
	});

	it('returns 503 when no websocket stub is available', async () => {
		const { response } = await run(
			{ getWebsocket: () => undefined },
			makeEvent({ locals: auth_locals }),
		);
		expect(response.status).toBe(503);
	});

	it('forwards authorized requests to the DO with X-WS-Meta from auth locals', async () => {
		const { stub, fetch_mock } = makeStub();
		const { response } = await run(
			{ getWebsocket: () => stub },
			makeEvent({ locals: auth_locals }),
		);

		expect(response.status).toBe(200);
		expect(fetch_mock).toHaveBeenCalledTimes(1);
		const [url, init] = fetch_mock.mock.calls[0] as unknown as [
			string,
			{ headers: Headers; method: string },
		];
		expect(url).toBe('https://example.com/api/websocket');
		expect(init.method).toBe('GET');
		expect(init.headers.get('Upgrade')).toBe('websocket');
		expect(JSON.parse(init.headers.get('X-WS-Meta')!)).toEqual({
			room: 'org1',
			// The connection lasts as long as the session JWT it was authorized with.
			expires_at: 1_900_000_000_000,
			meta: {
				user_id: 'u1',
				user_name: 'Ada',
				user_auth_id: 'auth1',
				user_session_id: 'sess1',
				permission: 7,
			},
		});
	});

	it('forwards metadata from a custom authorize callback', async () => {
		const { stub, fetch_mock } = makeStub();
		await run(
			{
				authorize: async () => ({ room: 'r1', meta: { role: 'admin' } }),
				getWebsocket: () => stub,
			},
			makeEvent(),
		);

		const [, init] = fetch_mock.mock.calls[0] as unknown as [
			string,
			{ headers: Headers },
		];
		expect(JSON.parse(init.headers.get('X-WS-Meta')!)).toEqual({
			room: 'r1',
			meta: { role: 'admin' },
		});
	});

	it('hands getWebsocket the authorize result, so the room it routes to is the authorized one', async () => {
		const { stub } = makeStub();
		const getWebsocket = vi.fn(() => stub);
		const session_meta = { room: 'r1', meta: { user_id: 'u1' } };
		await run({ authorize: () => session_meta, getWebsocket }, makeEvent());

		expect(getWebsocket).toHaveBeenCalledTimes(1);
		expect(getWebsocket.mock.calls[0]).toEqual([expect.anything(), session_meta]);
	});

	describe('Origin', () => {
		it('lets a same-origin upgrade through', async () => {
			const { stub, fetch_mock } = makeStub();
			const { response } = await run(
				{ getWebsocket: () => stub },
				makeEvent({ locals: auth_locals, origin: 'https://example.com' }),
			);
			expect(response.status).toBe(200);
			expect(fetch_mock).toHaveBeenCalledTimes(1);
		});

		it('lets an upgrade through when a TLS proxy makes the request URL http', async () => {
			const { stub, fetch_mock } = makeStub();
			const event = makeEvent({ locals: auth_locals, origin: 'https://example.com' });
			(event as { url: URL }).url = new URL('http://example.com/api/websocket');
			const { response } = await run({ getWebsocket: () => stub }, event);
			expect(response.status).toBe(200);
			expect(fetch_mock).toHaveBeenCalledTimes(1);
		});

		it('refuses an upgrade from another origin with 403', async () => {
			const { stub, fetch_mock } = makeStub();
			const { response, resolve } = await run(
				{ getWebsocket: () => stub },
				makeEvent({ locals: auth_locals, origin: 'https://evil.example.net' }),
			);
			expect(response.status).toBe(403);
			expect(fetch_mock).not.toHaveBeenCalled();
			expect(resolve).not.toHaveBeenCalled();
		});

		it('lets an upgrade from a listed origin through', async () => {
			const { stub, fetch_mock } = makeStub();
			const { response } = await run(
				{ getWebsocket: () => stub, allowed_origins: ['https://admin.example.net'] },
				makeEvent({ locals: auth_locals, origin: 'https://admin.example.net' }),
			);
			expect(response.status).toBe(200);
			expect(fetch_mock).toHaveBeenCalledTimes(1);
		});

		it('refuses an http origin on the same host when the request is https', async () => {
			// Without HSTS a network attacker can serve an http: page on the host
			const { stub, fetch_mock } = makeStub();
			const { response } = await run(
				{ getWebsocket: () => stub },
				makeEvent({ locals: auth_locals, origin: 'http://example.com' }),
			);
			expect(response.status).toBe(403);
			expect(fetch_mock).not.toHaveBeenCalled();
		});

		it('matches a listed origin regardless of case and a trailing slash', async () => {
			const { stub, fetch_mock } = makeStub();
			const { response } = await run(
				{
					getWebsocket: () => stub,
					allowed_origins: ['not a url', 'https://Admin.example.net/'],
				},
				makeEvent({ locals: auth_locals, origin: 'https://admin.example.net' }),
			);
			expect(response.status).toBe(200);
			expect(fetch_mock).toHaveBeenCalledTimes(1);
		});

		it('treats the Upgrade header case-insensitively', async () => {
			const { stub, fetch_mock } = makeStub();
			const event = makeEvent({
				locals: auth_locals,
				origin: 'https://evil.example.net',
			});
			event.request.headers.set('Upgrade', 'WebSocket');
			const { response, resolve } = await run({ getWebsocket: () => stub }, event);
			expect(response.status).toBe(403);
			expect(resolve).not.toHaveBeenCalled();
			expect(fetch_mock).not.toHaveBeenCalled();
		});

		it('lets an upgrade with no Origin header through', async () => {
			const { stub, fetch_mock } = makeStub();
			const { response } = await run(
				{ getWebsocket: () => stub },
				makeEvent({ locals: auth_locals }),
			);
			expect(response.status).toBe(200);
			expect(fetch_mock).toHaveBeenCalledTimes(1);
		});
	});
});
