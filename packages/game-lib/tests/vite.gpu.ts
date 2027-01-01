import { defineConfig } from 'vite';

export default defineConfig({
	// Keep TSL and the renderer on the same Three instance and preserve WASM asset URLs.
	resolve: { dedupe: ['three'] },
	optimizeDeps: { exclude: ['three', '@zylem/runtime', '@zylem/behaviors'] },
});
