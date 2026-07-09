import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'playwright-report', 'test-results'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // Service worker: classic script with worker globals, no module system.
    files: ['public/sw.js'],
    languageOptions: {
      globals: {
        self: 'readonly',
        fetch: 'readonly',
      },
    },
  },
  {
    // Node test/dev scripts that also embed browser code in page.evaluate().
    files: ['tests/**/*.mjs', 'scripts/**/*.{mjs,js}'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        window: 'readonly',
        document: 'readonly',
        location: 'readonly',
        navigator: 'readonly',
        caches: 'readonly',
        localStorage: 'readonly',
        MediaStream: 'readonly',
        Event: 'readonly',
        DOMException: 'readonly',
      },
    },
  },
);
