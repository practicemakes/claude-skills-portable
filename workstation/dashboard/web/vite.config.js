import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API = `http://127.0.0.1:${process.env.DASHBOARD_PORT || 7420}`;
const DEV_PORT = 5173;

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: DEV_PORT,
    strictPort: true,
    proxy: {
      '/api': {
        target: API,
        changeOrigin: true,
        // server.js takes writes only from its own origin. Vouch for the dev
        // page and nothing else, so a foreign origin still gets refused.
        ws: true, // the session shell
        configure: (proxy) => {
          const vouch = (req, incoming) => {
            const origin = incoming.headers.origin || '';
            if (origin === `http://127.0.0.1:${DEV_PORT}` || origin === `http://localhost:${DEV_PORT}`) req.setHeader('origin', API);
          };
          proxy.on('proxyReq', vouch);
          proxy.on('proxyReqWs', vouch);
        },
      },
    },
  },
});
