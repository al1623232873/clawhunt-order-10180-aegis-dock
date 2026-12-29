import { defineConfig } from 'vite';

// AegisDock Order #10180 — strictly offline single-origin static build
export default defineConfig({
  base: './',
  server: {
    fs: {
      allow: ['..'],
    },
  },
  build: {
    outDir: 'dist',
    assetsDir: 'chunks',
    sourcemap: false,
    target: 'es2022',
    minify: 'esbuild',
  },
});
