import { DelightError } from '@delightstack/utilities';

/**
 * The RPC between the main thread and the database worker.
 *
 * Every call travels over one port: a request id, a method name and its
 * arguments go in, a result or an error comes back under the same id. A
 * function argument never crosses: the caller keeps it, registered under one
 * id however many calls pass it, and the worker gets a stand-in per call that
 * invokes it with messages over the same port. When the worker lets go of a
 * stand-in (it is garbage collected), the caller is told to release it; the
 * function is dropped once every stand-in sent for it has been released.
 *
 * Errors cross the way structured clone allows: an `Error` as its name,
 * message and stack (which is why the worker throws
 * `DelightError.transferable`, whose message carries every field), anything
 * else as itself.
 */

/** What the messages travel over: a dedicated `Worker`, a worker's global scope, or a `MessagePort`. */
export interface RpcEndpoint {
	postMessage(message: unknown): void;
	addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
	removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
	/** A `MessagePort` delivers nothing to `addEventListener` until started. */
	start?(): void;
}

/**
 * The caller's view of a worker object: every method returns a promise, and a
 * plain property (a getter) becomes a method that resolves with its value.
 */
export type Remote<T> = {
	readonly [K in keyof T]: T[K] extends (...args: infer A) => infer R
		? (...args: A) => Promise<Awaited<R>>
		: () => Promise<T[K]>;
};

/** One caller-side connection to an {@link expose}d object. */
export interface RpcConnection<T> {
	readonly remote: Remote<T>;
	/**
	 * Stop using the port: every call still waiting rejects with a 503
	 * `worker_closed`, so does every later call, and every registered function
	 * is released. Closing the port itself is the owner's job.
	 */
	close(): void;
}

type WireError =
	| { is_error: true; value: { name: string; message: string; stack?: string } }
	| { is_error: false; value: unknown };

type RpcMessage =
	| {
			rpc: 'call';
			id: number;
			method: string;
			args: unknown[];
			/** `[argument index, function id]` for every function argument. */
			callbacks: [number, number][];
	  }
	| { rpc: 'invoke'; id: number; callback: number; args: unknown[] }
	| { rpc: 'release'; callback: number }
	| { rpc: 'reply'; id: number; ok: true; value: unknown }
	| { rpc: 'reply'; id: number; ok: false; error: WireError };

type Pending = { resolve: (value: unknown) => void; reject: (error: unknown) => void };

const RPC_KINDS = new Set(['call', 'invoke', 'release', 'reply']);

function isRpcMessage(data: unknown): data is RpcMessage {
	return (
		typeof data === 'object' &&
		data !== null &&
		RPC_KINDS.has((data as { rpc?: unknown }).rpc as string)
	);
}

function toWire(error: unknown): WireError {
	if (error instanceof Error) {
		return {
			is_error: true,
			value: { name: error.name, message: error.message, stack: error.stack },
		};
	}
	return { is_error: false, value: error };
}

function fromWire(wire: WireError): unknown {
	if (!wire.is_error) return wire.value;
	return Object.assign(new Error(wire.value.message), wire.value);
}

/** Post `message`; `false` when it could not be cloned (or the port refused it). */
function send(endpoint: RpcEndpoint, message: RpcMessage): boolean {
	try {
		endpoint.postMessage(message);
		return true;
	} catch {
		return false;
	}
}

/**
 * Answer a request: `run`'s value, or what it threw. A value that cannot be
 * cloned is answered with an error instead of never.
 */
async function answer(endpoint: RpcEndpoint, id: number, run: () => unknown) {
	let message: RpcMessage;
	try {
		message = { rpc: 'reply', id, ok: true, value: await run() };
	} catch (error) {
		message = { rpc: 'reply', id, ok: false, error: toWire(error) };
	}
	if (send(endpoint, message)) return;
	send(endpoint, {
		rpc: 'reply',
		id,
		ok: false,
		error: toWire(
			DelightError.transferable({
				message: 'The answer could not be sent across the worker boundary',
				status: 500,
				code: 'not_cloneable',
			}),
		),
	});
}

function settle(pending: Pending, message: Extract<RpcMessage, { rpc: 'reply' }>) {
	if (message.ok) pending.resolve(message.value);
	else pending.reject(fromWire(message.error));
}

/**
 * Serve `target`'s methods (and getters) over `endpoint`. Only members of the
 * object and its own class answer; anything else rejects as unknown.
 */
export function expose(target: object, endpoint: RpcEndpoint): void {
	const prototype: unknown = Object.getPrototypeOf(target);
	/** `stand_in` tells apart the stand-ins of one function: each call makes one. */
	const invokes = new Map<number, Pending & { stand_in: number }>();
	let last_invoke = 0;
	let last_stand_in = 0;

	// A stand-in the worker dropped can never be called again: the caller may
	// let its use of the function go. An invoke made through it can still be
	// unanswered, because the worker kept the promise but not the stand-in.
	// Its answer may well be on the way, but from here it cannot be told apart
	// from one on a port that will never answer, and an awaiting promise must
	// not hang: it rejects.
	const finalizer = new FinalizationRegistry<{ callback: number; stand_in: number }>(
		({ callback, stand_in }) => {
			for (const [id, pending] of invokes) {
				if (pending.stand_in !== stand_in) continue;
				invokes.delete(id);
				pending.reject(
					new DelightError({
						message: 'The callback was released before it answered',
						status: 410,
						code: 'callback_released',
					}),
				);
			}
			send(endpoint, { rpc: 'release', callback });
		},
	);

	const standIn = (callback: number) => {
		const stand_in = ++last_stand_in;
		const invoke = (...args: unknown[]): Promise<unknown> => {
			const id = ++last_invoke;
			const result = new Promise<unknown>((resolve, reject) => {
				invokes.set(id, { stand_in, resolve, reject });
			});
			// Most invokes are never awaited (a subscription result): their
			// rejection must not surface as an unhandled one.
			result.catch(() => {});
			try {
				endpoint.postMessage({ rpc: 'invoke', id, callback, args } satisfies RpcMessage);
			} catch (error) {
				invokes.get(id)?.reject(error);
				invokes.delete(id);
			}
			return result;
		};
		finalizer.register(invoke, { callback, stand_in });
		return invoke;
	};

	const call = (method: string, args: unknown[]) => {
		const known =
			method !== 'constructor' &&
			(Object.hasOwn(target, method) ||
				(typeof prototype === 'object' &&
					prototype !== null &&
					Object.hasOwn(prototype, method)));
		if (!known) {
			throw DelightError.transferable({
				message: `Unknown worker method: ${method}`,
				status: 400,
				code: 'unknown_method',
			});
		}
		const member: unknown = Reflect.get(target, method);
		return typeof member === 'function'
			? (member as (...args: unknown[]) => unknown).apply(target, args)
			: member;
	};

	endpoint.addEventListener('message', (event) => {
		const message: unknown = event.data;
		if (!isRpcMessage(message)) return;
		if (message.rpc === 'reply') {
			const pending = invokes.get(message.id);
			if (!pending) return;
			invokes.delete(message.id);
			settle(pending, message);
			return;
		}
		if (message.rpc !== 'call') return;
		const args = [...message.args];
		for (const [index, callback] of message.callbacks) args[index] = standIn(callback);
		void answer(endpoint, message.id, () => call(message.method, args));
	});
	endpoint.start?.();
}

/** Connect to an object {@link expose}d on the other side of `endpoint`. */
export function wrap<T extends object>(endpoint: RpcEndpoint): RpcConnection<T> {
	const calls = new Map<number, Pending>();
	// One id per function, however many calls pass it: each call gives the
	// worker one more stand-in, and each stand-in it drops sends one `release`,
	// so the function goes once every stand-in has been released.
	const callbacks = new Map<
		number,
		{ fn: (...args: unknown[]) => unknown; uses: number }
	>();
	const callback_ids = new WeakMap<object, number>();
	let last_call = 0;
	let last_callback = 0;
	let closed = false;

	const closedError = () =>
		new DelightError({
			message: 'The database worker connection closed before the call finished',
			status: 503,
			code: 'worker_closed',
		});

	const onMessage = (event: MessageEvent) => {
		const message: unknown = event.data;
		if (!isRpcMessage(message)) return;
		switch (message.rpc) {
			case 'reply': {
				const pending = calls.get(message.id);
				if (!pending) return;
				calls.delete(message.id);
				settle(pending, message);
				return;
			}
			case 'invoke': {
				void answer(endpoint, message.id, () => {
					const callback = callbacks.get(message.callback);
					if (!callback) {
						throw new DelightError({
							message: 'The callback was released',
							status: 410,
							code: 'callback_released',
						});
					}
					return callback.fn(...message.args);
				});
				return;
			}
			case 'release':
				releaseCallback(message.callback);
				return;
		}
	};

	const releaseCallback = (id: number) => {
		const callback = callbacks.get(id);
		if (!callback || --callback.uses > 0) return;
		callbacks.delete(id);
		callback_ids.delete(callback.fn);
	};
	endpoint.addEventListener('message', onMessage);
	endpoint.start?.();

	const call = (method: string, args: unknown[]): Promise<unknown> => {
		if (closed) return Promise.reject(closedError());
		const id = ++last_call;
		const wire_args = [...args];
		const wire_callbacks: [number, number][] = [];
		args.forEach((arg, index) => {
			if (typeof arg !== 'function') return;
			const fn = arg as (...args: unknown[]) => unknown;
			let callback = callback_ids.get(fn);
			const registered = callback === undefined ? undefined : callbacks.get(callback);
			if (callback !== undefined && registered) {
				registered.uses++;
			} else {
				callback = ++last_callback;
				callbacks.set(callback, { fn, uses: 1 });
				callback_ids.set(fn, callback);
			}
			wire_args[index] = null;
			wire_callbacks.push([index, callback]);
		});
		return new Promise((resolve, reject) => {
			calls.set(id, { resolve, reject });
			try {
				endpoint.postMessage({
					rpc: 'call',
					id,
					method,
					args: wire_args,
					callbacks: wire_callbacks,
				} satisfies RpcMessage);
			} catch (error) {
				calls.delete(id);
				// No stand-in was made for these uses, so none will be released.
				for (const [, callback] of wire_callbacks) releaseCallback(callback);
				reject(error);
			}
		});
	};

	const remote = new Proxy(
		{},
		{
			get(_, property) {
				// `then` must read as absent, or awaiting the remote (resolving a
				// promise with it) would call the worker.
				if (typeof property !== 'string' || property === 'then') return undefined;
				return (...args: unknown[]) => call(property, args);
			},
		},
	) as Remote<T>;

	return {
		remote,
		close() {
			if (closed) return;
			closed = true;
			endpoint.removeEventListener('message', onMessage);
			callbacks.clear();
			const error = closedError();
			for (const pending of calls.values()) pending.reject(error);
			calls.clear();
		},
	};
}
