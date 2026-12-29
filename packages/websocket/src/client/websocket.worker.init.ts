import { DelightError, generateID } from '@delightstack/utilities';
import type {
	MessageEndpoint,
	WebsocketWorker,
	WorkerMethod,
	WorkerRequest,
	WorkerResponse,
} from './websocket.worker.js';

/** The worker's methods, called from a tab: every call resolves asynchronously */
export type WorkerRemote = {
	[K in WorkerMethod]: (
		...args: Parameters<WebsocketWorker[K]>
	) => Promise<Awaited<ReturnType<WebsocketWorker[K]>>>;
};

/** The worker as this tab sees it */
export interface WsWorker extends WorkerRemote {
	/** This tab's id; the worker counts the tab's place in each room by it */
	readonly tab_id: string;
	/** The Web Lock this tab holds until it closes, or null without Web Locks */
	readonly tab_lock: string | null;
}

let cached: Promise<WsWorker> | undefined;

/**
 * Call the worker served on the other end of `endpoint`. A call the worker
 * fails rejects with the `DelightError` it threw. Once `failures` fires
 * `error`, every pending call and every later one rejects with a 503.
 */
export function wrapPort(
	endpoint: MessageEndpoint,
	failures?: EventTarget,
): WorkerRemote {
	const pending = new Map<
		number,
		{ resolve: (result: unknown) => void; reject: (error: DelightError) => void }
	>();
	let next_id = 0;
	let failure: DelightError | null = null;
	failures?.addEventListener('error', () => {
		failure ??= new DelightError({
			message: 'The websocket worker stopped',
			status: 503,
		});
		for (const call of pending.values()) call.reject(failure);
		pending.clear();
	});
	endpoint.addEventListener('message', (event) => {
		const response = event.data as WorkerResponse | null;
		const call = typeof response?.id === 'number' ? pending.get(response.id) : undefined;
		if (!response || !call) return;
		pending.delete(response.id);
		if ('error' in response) call.reject(new DelightError(response.error));
		else call.resolve(response.result);
	});
	endpoint.start?.();
	const method =
		(name: WorkerMethod) =>
		(...args: unknown[]) =>
			new Promise<unknown>((resolve, reject) => {
				if (failure) return reject(failure);
				const id = ++next_id;
				pending.set(id, { resolve, reject });
				endpoint.postMessage({ id, method: name, args } satisfies WorkerRequest);
			});
	return {
		connect: method('connect'),
		disconnect: method('disconnect'),
		send: method('send'),
		nudge: method('nudge'),
		getStatus: method('getStatus'),
	} as WorkerRemote;
}

/**
 * Take a Web Lock named for this tab and hold it until the tab goes away. The
 * worker asks for the same lock, so it hears when the tab closes, crashes or
 * reloads. Resolves with the lock's name once it is held, or null when the tab
 * has no Web Locks (insecure origin, old browser).
 */
async function holdTabLock(tab_id: string): Promise<string | null> {
	const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
	if (!locks) return null;
	const name = `delightstack-websocket-tab:${tab_id}`;
	return new Promise((resolve) => {
		locks
			.request(name, () => {
				resolve(name);
				return new Promise<never>(() => {});
			})
			.catch(() => resolve(null));
	});
}

/**
 * Returns this tab's connection to the WebsocketWorker.
 * Uses SharedWorker in production, regular Worker in dev.
 * Returns the same promise on repeated calls (singleton), until the worker
 * fails: then the next call builds a new one.
 */
export function getWsWorker(dev = false): Promise<WsWorker> {
	if (cached) return cached;

	const building = (async () => {
		// Not crypto.randomUUID(): it needs a secure context, and an insecure one is
		// where the no-Web-Locks fallback runs
		const tab_id = generateID();
		// Held before the first call, so the worker can never be granted it early
		const tab_lock = await holdTabLock(tab_id);

		let raw: Worker | SharedWorker;
		let endpoint: MessageEndpoint;
		let close: () => void;
		if (typeof SharedWorker !== 'undefined' && !dev) {
			const sw = new SharedWorker(new URL('./websocket.worker.js', import.meta.url), {
				type: 'module',
			});
			raw = sw;
			endpoint = sw.port;
			close = () => sw.port.close();
		} else {
			const w = new Worker(new URL('./websocket.worker.js', import.meta.url), {
				type: 'module',
			});
			raw = w;
			endpoint = w;
			close = () => w.terminate();
		}
		// A script that does not load (a 404 after a deploy, CSP) or a worker that
		// dies answers no call. Let it go, so the next connect() builds a new one
		// instead of waiting on this one forever.
		raw.addEventListener(
			'error',
			() => {
				if (cached === building) cached = undefined;
				close();
			},
			{ once: true },
		);
		return { ...wrapPort(endpoint, raw), tab_id, tab_lock };
	})();
	cached = building;
	building.catch(() => {
		if (cached === building) cached = undefined;
	});

	return building;
}
