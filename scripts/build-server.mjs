import { build } from 'esbuild';

// Bundle the signaling/static server to a single ESM file for production.
// We use esbuild's JS API rather than its CLI bin to avoid a pnpm shim quirk
// that tries to run esbuild's native binary through Node.
await build({
  entryPoints: ['src/server/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: 'dist/server/index.js',
  // ws's optional native speedups — left external (optional at runtime).
  external: ['bufferutil', 'utf-8-validate'],
  // ws is CommonJS and dynamically requires Node builtins. In an ESM bundle
  // esbuild's require shim needs a real `require` to delegate to.
  banner: {
    js: "import { createRequire as __createRequire } from 'module'; const require = __createRequire(import.meta.url);",
  },
  logLevel: 'info',
});

console.log('[build] server bundled → dist/server/index.js');
