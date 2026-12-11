'use strict';
// Checagem de sintaxe (node --check) de todo JavaScript que vai para producao.
//
// Ate a V2.5.6.2 o "check:js" conferia so js/v2.js; um erro de sintaxe em
// js/social.js, public-forms/ ou nos servidores passava com o check verde.
// A lista e montada por varredura de pasta, entao arquivo novo ja entra.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

function varrer(dir, filtro, recursivo) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) throw new Error(`Pasta esperada ausente: ${dir}`);
  const saida = [];
  for (const entrada of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.posix.join(dir, entrada.name);
    if (entrada.isDirectory()) {
      if (recursivo) saida.push(...varrer(rel, filtro, recursivo));
    } else if (filtro.test(entrada.name)) {
      saida.push(rel);
    }
  }
  return saida;
}

function arquivo(rel) {
  if (!fs.existsSync(path.join(root, rel))) throw new Error(`Arquivo esperado ausente: ${rel}`);
  return [rel];
}

const alvos = [
  ...varrer('js', /\.(c|m)?js$/, true),
  ...varrer('public-forms', /\.(c|m)?js$/, false),
  ...arquivo('server-forms/server.cjs'),
  ...arquivo('server/atlas-files/server.cjs'),
  ...varrer('server/atlas-api/src', /\.cjs$/, false),
  ...arquivo('service-worker.js'),
  ...arquivo('worker-security.js'),
].sort();

let falhas = 0;
for (const rel of alvos) {
  const r = spawnSync(process.execPath, ['--check', path.join(root, rel)], { encoding: 'utf8' });
  if (r.status === 0) {
    console.log(`  ok   ${rel}`);
  } else {
    falhas += 1;
    console.log(`  FALHA ${rel}\n${(r.stderr || r.stdout || '').trim()}`);
  }
}

console.log(`\n${alvos.length} arquivo(s) conferido(s); ${falhas === 0 ? 'sintaxe OK' : `${falhas} FALHA(S)`}`);
process.exit(falhas === 0 ? 0 : 1);
