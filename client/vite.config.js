import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // Force the browser ESM bundle for @vladmandic/human.
      // Without this Vite resolves the package.json "main" field which points
      // to human.node.js (requires @tensorflow/tfjs-node — server-only) and
      // the Human engine silently fails to load in the browser.
      '@vladmandic/human': path.resolve(
        __dirname,
        'node_modules/@vladmandic/human/dist/human.esm.js'
      )
    }
  },
  optimizeDeps: {
    // Exclude from pre-bundling: human.esm.js bundles TF.js internally and
    // must be served as-is to avoid Vite mangling its dynamic backend imports.
    exclude: ['@vladmandic/human']
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true
      },
      '/uploads': {
        target: 'http://localhost:5000',
        changeOrigin: true
      }
    }
  }
});
