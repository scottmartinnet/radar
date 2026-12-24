import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { fileURLToPath } from 'node:url';

/** The bzip2 package expects webpack to turn require('./module.wasm') into a URL; src/bz2-url.ts supplies it here. */
const bz2Url = () => ({
  name: 'bz2-url',
  transform(code: string, id: string) {
    if (!id.includes('wasm-bz2/wasm/module.js')) return null;
    return { code: code.replace('require("./module.wasm")', 'globalThis.bz2WasmUrl'), map: null };
  },
});

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [bz2Url(), ...(mode === 'phone' ? [basicSsl()] : [])], // phones share location and motion only with https pages
  // The Level II decoder imports node's zlib for old gzipped files; current files are bzip2.
  resolve: { alias: { 'node:zlib': fileURLToPath(new URL('./src/no-zlib.ts', import.meta.url)) } },
  worker: { format: 'es', plugins: () => [bz2Url()] },
  build: { target: 'es2022' },
  optimizeDeps: {
    exclude: ['nexrad-level-2-data'],
    include: ['nexrad-level-2-data > @foxglove/wasm-bz2'],
    rolldownOptions: { plugins: [bz2Url()] },
  },
}));
