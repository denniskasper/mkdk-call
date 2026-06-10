import { defineConfig } from 'vite';
import pkg from './package.json';

// The signaling server runs as a separate process in dev (Vite serves the
// client and proxies the WebSocket through to it). In production the Node
// server serves the built client AND the /ws endpoint from one port.
const signalingPort = process.env.SIGNALING_PORT ?? '8080';

export default defineConfig({
  // package.json is the single source of truth for the semver shown in the UI.
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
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
