import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The backend listens on PORT, the same variable the server reads. 3737 is the server's default
// (DEFAULT_PORT in server/src/config.js; a server test fails if the two drift apart).
// changeOrigin must stay explicitly false: the backend refuses state-changing requests and
// WebSocket upgrades whose Origin host differs from their Host header, and Vite's string shorthand
// for a proxy ('/api': 'http://...') quietly turns changeOrigin on and rewrites Host.
const apiPort = process.env.PORT || 3737;

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: `http://localhost:${apiPort}`, changeOrigin: false },
      '/ws': { target: `ws://localhost:${apiPort}`, ws: true, changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
  },
});
