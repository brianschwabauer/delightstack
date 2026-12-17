// The Workers bundler turns an imported .wasm file into a compiled
// WebAssembly.Module, which is what argon2-wasm-edge's setWASMModules takes.
declare module 'argon2-wasm-edge/wasm/argon2.wasm' {
	const argon2_wasm: WebAssembly.Module;
	export default argon2_wasm;
}

declare module 'argon2-wasm-edge/wasm/blake2b.wasm' {
	const blake2b_wasm: WebAssembly.Module;
	export default blake2b_wasm;
}
