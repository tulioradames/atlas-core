'use strict';
// ESLint (flat config). Foco em erros de correcao, nao em estilo: parte do
// "recommended" fica desligada ou como aviso, sempre com o motivo ao lado.
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  {
    ignores: [
      '**/node_modules/**',
      'assets/vendor/**',
      'appscript/**',
      'supabase/**',
      'test-results/**',
      'playwright-report/**',
    ],
  },
  js.configs.recommended,
  {
    linterOptions: {
      // Os testes ainda trazem "eslint-disable no-eval/no-new-func" de antes
      // desta configuracao; nao vale a pena avisar sobre eles.
      reportUnusedDisableDirectives: 'off',
    },
    rules: {
      // Avisos (nao derrubam o CI) - o codigo atual tem casos conhecidos.
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }],
      'no-unreachable': 'warn',
      // "catch (_) {}" e usado de proposito para ignorar falhas nao criticas.
      'no-empty': ['error', { allowEmptyCatch: true }],
      // Estilo/ruido: desligadas.
      'no-useless-escape': 'off',
      'no-useless-assignment': 'off',
      'preserve-caught-error': 'off',
      // Regex de sanitizacao removem caracteres de controle de proposito.
      'no-control-regex': 'off',
      // Testes conferem trechos de codigo com espacamento literal.
      'no-regex-spaces': 'off',
    },
  },
  // Navegador: app (js/), formularios publicos, config e scripts de assets.
  {
    files: ['js/**/*.js', 'public-forms/**/*.js', 'config/**/*.js', 'assets/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: { ...globals.browser },
    },
  },
  // Scripts de navegador que tambem exportam para os testes em Node (UMD).
  {
    files: ['js/icon-gallery.js', 'js/recent-files.js', 'public-forms/form-core.js'],
    languageOptions: { globals: { module: 'readonly' } },
  },
  // AtlasFormCore e publicado por public-forms/form-core.js (carregado antes).
  {
    files: ['js/public-forms-manager.js', 'public-forms/form.js'],
    languageOptions: { globals: { AtlasFormCore: 'readonly' } },
  },
  {
    files: ['service-worker.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: { ...globals.serviceworker },
    },
  },
  // Cloudflare Worker (modulo ES; Request/Response/fetch sao globais da Web).
  {
    files: ['worker-security.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.serviceworker },
    },
  },
  // Node: servidores, testes e ferramentas (CommonJS).
  {
    files: ['server/**/*.{js,cjs}', 'server-forms/**/*.{js,cjs}', 'tests/**/*.{js,cjs}', 'tools/**/*.{js,cjs}', 'eslint.config.cjs'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },
  // Testes com Playwright: o corpo de page.evaluate() roda no navegador.
  {
    files: ['tests/**/*.{js,cjs}'],
    languageOptions: { globals: { ...globals.browser } },
  },
  // Testes que extraem funcoes de js/v2.js e as avaliam (eval/new Function)
  // ou que chamam globais criados pela propria pagina no navegador: os nomes
  // so existem em tempo de execucao, entao no-undef nao se aplica.
  {
    files: [
      'tests/attachment-versions-unit.cjs',
      'tests/board-views-unit.cjs',
      'tests/correcoes-r3-unit.cjs',
      'tests/formula-engine-unit.cjs',
      'tests/image-preview-fallback-unit.cjs',
      'tests/notification-dedup-browser.cjs',
      'tests/perda-de-trabalho-v2-4-2-unit.cjs',
      'tests/public-forms-browser.cjs',
      'tests/storage-types-unit.cjs',
      'tests/manual/forms-live.cjs',
    ],
    rules: { 'no-undef': 'off' },
  },
];
