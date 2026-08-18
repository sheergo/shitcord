import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(
      process.env.VITE_APP_VERSION || `dev-${Date.now()}`
    ),
  },
  server: {
    proxy: {
      '/api': 'http://localhost:3001',
      // TEMP-DIAG: proxy WebSocket to local signaling server for 3-tab repro
      '/ws': { target: 'ws://localhost:3001', ws: true },
    },
  },
});
