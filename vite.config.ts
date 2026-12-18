import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base './' so the production bundle loads from file:// inside Electron.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome128',
    sourcemap: false,
  },
  server: { port: 5173, strictPort: true },
  worker: { format: 'es' },
});
