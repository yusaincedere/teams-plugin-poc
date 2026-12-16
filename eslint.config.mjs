import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['dist/**', 'test-results/**', 'playwright-report/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ['src/**/*.{ts,tsx}', 'graph-demo/public/*.js'], languageOptions: { globals: globals.browser } },
  { files: ['public/*.js'], languageOptions: { globals: { ...globals.audioWorklet } } },
  { files: ['scripts/*.mjs', 'eslint.config.mjs', 'server/**/*.ts'], languageOptions: { globals: globals.node } },
);
