// Textos exibidos nos formularios publicos e no gerenciador de formularios
// precisam estar acentuados. Este teste procura palavras comuns escritas sem
// acento nos arquivos que montam essas telas. Para evitar falso positivo:
// comentarios sao removidos, caminhos de URL (/formularios/...) e nomes de
// RPC/tabela (atlas_v2_...) sao ignorados, e a lista de palavras e curta.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const files = [
  'public-forms/index.html',
  'public-forms/form-core.js',
  'public-forms/form.js',
  'js/public-forms-manager.js',
];

const words = [
  'nao', 'Nao', 'formulario', 'Formulario', 'formularios', 'Formularios',
  'possivel', 'operacao', 'alteracoes', 'Titulo', 'Descricao', 'Previa',
  'Obrigatoria', 'indisponivel', 'Numero', 'Periodo', 'Inicio', 'Confirmacao',
  'Localizacao', 'Avaliacao', 'maximo', 'conexao', 'invalido', 'Endereco',
  'disponiveis', 'excluido', 'deixara', 'ACAO', 'Ate', 'apos',
];
const pattern = new RegExp(`(?<![\\w/._-])(${words.join('|')})(?![\\w/_-])`, 'g');

function stripNonText(source, file) {
  let text = source;
  if (file.endsWith('.js')) {
    text = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  } else {
    text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  }
  return text
    .replace(/\/formularios\/[^\s'"`]*/g, ' ')
    .replace(/atlas_v2_[a-z0-9_]+/g, ' ');
}

const failures = [];
for (const file of files) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  stripNonText(source, file).split(/\r?\n/).forEach((line, index) => {
    const found = [...line.matchAll(pattern)].map((match) => match[1]);
    if (found.length) failures.push(`${file}:${index + 1}: ${[...new Set(found)].join(', ')}`);
  });
}

assert.deepEqual(failures, [], `Textos sem acento em telas de formulario:\n${failures.join('\n')}`);

// Regressao do formulario publico: a resposta nao-JSON nao pode virar
// "Unexpected token '<'" na tela.
const formJs = fs.readFileSync(path.join(root, 'public-forms/form.js'), 'utf8');
assert(/try \{ result = await response\.json\(\); \} catch/.test(formJs), 'form.js precisa tratar resposta que nao e JSON.');

// Periodo: os dois campos tem id/label e o fim nao pode ser anterior ao inicio.
const core = require(path.join(root, 'public-forms/form-core.js'));
const html = core.markup({ submissionMode: 'create', fields: [{ columnId: 'p1', type: 'period', label: 'Vigência', help: 'Informe o intervalo', required: true }] });
assert(html.includes('<fieldset class="form-question form-period-question"><legend>Vigência'), 'Período deveria usar fieldset/legend.');
assert(html.includes('id="question-p1-start"') && html.includes('id="question-p1-end"'), 'Campos do período sem id.');
assert(html.includes('aria-describedby="question-p1-help"') && html.includes('<small id="question-p1-help">'), 'Ajuda do campo não está ligada por aria-describedby.');
const fakeForm = (entries) => ({ entries });
global.FormData = class { constructor(form) { this.map = new Map(Object.entries(form.entries)); } get(key) { return this.map.has(key) ? this.map.get(key) : null; } has(key) { return this.map.has(key); } };
const definition = { submissionMode: 'create', fields: [{ columnId: 'p1', type: 'period', label: 'Vigência' }] };
assert.throws(() => core.answers(fakeForm({ __name__: 'X', 'p1:start': '2026-05-10', 'p1:end': '2026-05-01' }), definition), /fim não pode ser anterior/);
assert.deepEqual(core.answers(fakeForm({ __name__: 'X', 'p1:start': '2026-05-01', 'p1:end': '2026-05-10' }), definition).p1, { start: '2026-05-01', end: '2026-05-10' });

console.log(`PASS acentuação e acessibilidade dos formulários: ${files.length} arquivos verificados`);
