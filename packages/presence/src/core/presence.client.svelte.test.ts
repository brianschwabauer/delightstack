import { describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { PresenceClient } from './presence.client.svelte.js';
import type {
	PresenceIdentity,
	PresenceMessage,
	PresenceReactionMessage,
	PresenceTransport,
} from '../types/index.js';

// A transport whose `connected` flag is reactive, like the real websocket
// adapter's, so a connection flip can re-run effects that read it.
function reactiveTransport() {
	let connected = $state(true);
	let handler: ((m: PresenceMessage) => void) | null = null;
	const sent: PresenceMessage[] = [];
	const transport: PresenceTransport = {
		get connected() {
			return connected;
		},
		sessions: [],
		send: (m) => sent.push(m),
		on: (cb) => {
			handler = cb;
			return () => {
				if (handler === cb) handler = null;
			};
		},
	};
	return {
		transport,
		sent,
		deliver: (m: PresenceMessage) => handler?.(m),
		setConnected: (value: boolean) => (connected = value),
	};
}

const identity: PresenceIdentity = { user: { id: 'me', name: 'Me' }, orgId: 'org1' };

/** The client's default cursor throttle */
const DEFAULT_THROTTLE_MS = 45;

const remoteReaction = (): PresenceReactionMessage => ({
	event: 'presence:reaction',
	presence_id: 'p1',
	user: { id: 'alice', name: 'alice', color: '#abc' },
	emoji: '👍',
	page: '/a',
	at: Date.now(),
});

describe('PresenceClient started from an $effect', () => {
	it('does not restart on cursor, status, focus or connection changes', () => {
		const t = reactiveTransport();
		const c = new PresenceClient({ transport: t.transport, identity, page: () => '/a' });

		// The documented usage.
		let starts = 0;
		const cleanup = $effect.root(() => {
			$effect(() => {
				starts++;
				c.start();
				return () => c.destroy();
			});
		});
		flushSync();
		expect(starts).toBe(1);
		expect(t.sent.map((m) => m.event)).toEqual(['presence:update', 'presence:request']);
		t.sent.length = 0;

		c.setCursor({ x: 0.1, y: 0.2 });
		flushSync();
		c.setStatus('idle');
		flushSync();
		c.setFocus({ anchor: 'email' });
		flushSync();
		expect(starts).toBe(1);

		// A reconnect re-announces through the client's own edge watcher, without
		// tearing the client down.
		t.setConnected(false);
		flushSync();
		t.setConnected(true);
		flushSync();
		expect(starts).toBe(1);
		expect(t.sent.some((m) => m.event === 'presence:request')).toBe(true);
		expect(t.sent.some((m) => m.event === 'presence:remove')).toBe(false);

		cleanup();
		expect(t.sent.at(-1)?.event).toBe('presence:remove');
	});

	// The identity watcher's re-announce read the local state and page, so after
	// the first profile change every cursor move re-ran it and sent a full update
	// at once, skipping the cursor throttle.
	it('keeps throttling cursor moves after an identity change', () => {
		vi.useFakeTimers();
		try {
			const t = reactiveTransport();
			let user = $state({ id: 'me', name: 'Me' });
			const reactive_identity: PresenceIdentity = {
				get user() {
					return user;
				},
				orgId: 'org1',
			};
			const c = new PresenceClient({
				transport: t.transport,
				identity: reactive_identity,
				page: () => '/a',
			});
			c.start();
			flushSync();

			user = { id: 'me', name: 'Me Renamed' };
			flushSync();
			// The profile change itself is re-announced at once
			expect(t.sent.map((m) => m.event)).toContain('presence:update');
			t.sent.length = 0;

			for (let i = 1; i <= 10; i++) {
				c.setCursor({ x: i / 100, y: 0.5 });
				flushSync();
			}
			// Nothing goes out inside the throttle window
			expect(t.sent).toEqual([]);

			vi.advanceTimersByTime(DEFAULT_THROTTLE_MS);
			const updates = t.sent.filter((m) => m.event === 'presence:update');
			expect(updates).toHaveLength(1);
			expect(updates[0]).toMatchObject({ state: { cursor: { x: 0.1, y: 0.5 } } });
			c.destroy();
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps reaction and change listeners across destroy() and start()', () => {
		const t = reactiveTransport();
		const c = new PresenceClient({ transport: t.transport, identity, page: () => '/a' });
		c.start();
		const reactions: string[] = [];
		let changes = 0;
		c.onReaction((m) => reactions.push(m.emoji));
		c.onChange(() => changes++);

		c.destroy();
		c.start();

		t.deliver(remoteReaction());
		expect(reactions).toEqual(['👍']);
		t.deliver({
			event: 'presence:update',
			presence_id: 'p1',
			user: { id: 'alice', name: 'alice', color: '#abc' },
			state: { page: '/a' },
			clock: 1,
			t: Date.now(),
		});
		expect(changes).toBe(1);
		c.destroy();
	});
});
