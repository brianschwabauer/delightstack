/**
 * The Loro entry point for browser builds.
 *
 * Spike finding: `loro-crdt/web` streams and compiles the wasm off the main
 * thread. The default `browser` build fetches 3.2MB with a **synchronous XHR**
 * and decodes it byte by byte on the main thread — which alone would blow the
 * boot budget every consumer of this package cares about.
 *
 * The server counterpart is `loro.server.ts`, which pins `loro-crdt/bundler`.
 *
 * `loro-crdt/web` is wasm-bindgen's `web` target: importing it instantiates
 * nothing. Until its default export has been awaited, every Loro call reads an
 * undefined `wasm` and throws `Cannot read properties of undefined (reading
 * '__wbindgen_add_to_stack_pointer')`. The bundler and Node builds instantiate
 * at import, which is why no test ever saw it. So nothing in this package may
 * touch Loro at module scope, and every path that creates a `LoroDoc` awaits
 * {@link loroReady} first.
 */
import initLoroWasmExport from 'loro-crdt/web';

/**
 * wasm-bindgen's init, typed by hand. `web/index.d.ts` re-exports the wasm
 * module with `export *`, which drops its default, so TypeScript sees the
 * namespace object here; and under the Vitest alias it really is missing.
 */
const initLoroWasm = initLoroWasmExport as unknown as
	| (() => Promise<unknown>)
	| undefined;

let loro_ready: Promise<void> | undefined;

/**
 * Instantiate the wasm, once per realm. Idempotent; a failed fetch is retried
 * by the next call rather than cached.
 *
 * Under Vitest `loro-crdt/web` is aliased to the Node build, which is already
 * instantiated and has no init function, so there is nothing to wait for.
 */
export function loroReady(): Promise<void> {
	if (typeof initLoroWasm !== 'function') return Promise.resolve();
	if (loro_ready) return loro_ready;
	const ready = initLoroWasm().then(
		() => undefined,
		(error: unknown) => {
			loro_ready = undefined;
			throw error;
		},
	);
	loro_ready = ready;
	return ready;
}

export {
	LoroDoc,
	LoroList,
	LoroMap,
	LoroText,
	VersionVector,
	UndoManager,
	encodeFrontiers,
	decodeFrontiers,
} from 'loro-crdt/web';
export type { Cursor, ContainerID, LoroEventBatch, Frontiers, PeerID } from 'loro-crdt';
