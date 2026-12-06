import { defineConfig } from 'vite';
export default defineConfig({ server: { port: 14322, strictPort: true, proxy: {
  '/v1': 'http://127.0.0.1:14321', '/health': 'http://127.0.0.1:14321'
} }, build: { outDir: 'dist' } });
