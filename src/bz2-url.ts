import url from '../node_modules/@foxglove/wasm-bz2/wasm/module.wasm?url';

// Must run before the Level II decoder loads; see vite.config.ts.
(globalThis as { bz2WasmUrl?: string }).bz2WasmUrl = url;
