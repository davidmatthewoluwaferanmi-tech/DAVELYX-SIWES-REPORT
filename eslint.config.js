import js from '@eslint/js';
import globals from 'globals';

// Classic (non-module) browser scripts loaded with <script src>.
const CLASSIC_SCRIPTS = ['assets/js/app.js', 'assets/js/marketplace.js', 'assets/js/generate.js'];

export default [
  { ignores: ['node_modules/**', 'dist/**', 'coverage/**'] },
  js.configs.recommended,
  {
    files: ['assets/js/**/*.js'],
    ignores: CLASSIC_SCRIPTS,
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.browser },
  },
  {
    files: CLASSIC_SCRIPTS,
    languageOptions: { ecmaVersion: 'latest', sourceType: 'script', globals: globals.browser },
  },
  {
    files: ['scripts/**/*.mjs', 'tests/**/*.js', 'server/**/*.js', '*.config.js'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.node },
  },
  {
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  // Existing marketplace code: report, but do not fail CI on pre-existing dead code.
  { files: ['assets/js/sell-product.js'], rules: { 'no-unused-vars': 'warn' } },
];
