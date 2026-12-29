/**
 * An in-memory `navigator.locks` for Node versions without Web Locks (before
 * 24). Exclusive locks only, with `ifAvailable` and `query()`: what the client
 * and the worker use.
 */
type LockCallback = (lock: { name: string } | null) => unknown;

/** Locks by name: the first entry holds it, the rest wait their turn. */
const queues = new Map<string, Array<() => void>>();

async function requestLock(
	name: string,
	options: { ifAvailable?: boolean } | LockCallback,
	callback?: LockCallback,
): Promise<unknown> {
	const run = typeof options === 'function' ? options : callback!;
	const if_available = typeof options === 'function' ? false : options.ifAvailable;
	const queue = queues.get(name) ?? [];
	if (if_available && queue.length) return await run(null);
	queues.set(name, queue);
	await new Promise<void>((resolve) => {
		queue.push(resolve);
		if (queue.length === 1) resolve();
	});
	try {
		return await run({ name });
	} finally {
		queue.shift();
		if (queue.length) queue[0]();
		else queues.delete(name);
	}
}

async function queryLocks() {
	return {
		held: [...queues.keys()].map((name) => ({ name })),
		pending: [...queues].flatMap(([name, queue]) => queue.slice(1).map(() => ({ name }))),
	};
}

if (!('locks' in navigator)) {
	Object.defineProperty(navigator, 'locks', {
		configurable: true,
		value: { request: requestLock, query: queryLocks },
	});
}
