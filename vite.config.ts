import { defineConfig } from 'vite';

// The signaling server runs as a separate process in dev (Vite serves the
// client and proxies the WebSocket through to it). In production the Node
// server serves the built client AND the /ws endpoint from one port.
const signalingPort = process.env.SIGNALING_PORT ?? '8080';

export default defineConfig({
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/ws': {
        target: `ws://localhost:${signalingPort}`,
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
  },
});
