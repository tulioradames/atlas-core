'use strict';
// Gera CHECKSUMS_SHA256.txt a partir dos arquivos versionados no git.
//
// Uso:  npm run checksums          (regrava o arquivo)
//       npm run checksums -- --check  (so confere; sai com 1 se estiver defasado)
//
// O hash e do conteudo CANONICO do git (fim de linha LF), nao da copia local:
// no Windows com core.autocrlf=true a pasta de trabalho tem CRLF, e o mesmo
// commit geraria hashes diferentes em cada maquina. Arquivos que o git guarda
// como binario ou com CRLF/misto sao lidos byte a byte, como estao no indice.
//
// Entram todos os arquivos rastreados (git ls-files), exceto o proprio
// CHECKSUMS_SHA256.txt. Arquivo novo so entra depois de "git add".
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const SAIDA = 'CHECKSUMS_SHA256.txt';

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

// "i/lf    w/crlf  attr/                 \tcaminho"
const entradas = git(['ls-files', '--eol', '-z'])
  .split('\0')
  .filter(Boolean)
  .map((linha) => {
    const tab = linha.indexOf('\t');
    const indice = linha.slice(0, tab).trim().split(/\s+/)[0];
    return { caminho: linha.slice(tab + 1), indice };
  })
  .filter((e) => e.caminho !== SAIDA)
  .sort((a, b) => (a.caminho < b.caminho ? -1 : a.caminho > b.caminho ? 1 : 0));

const linhas = [];
for (const { caminho, indice } of entradas) {
  const abs = path.join(root, caminho);
  if (!fs.existsSync(abs)) continue; // removido na pasta e ainda nao "git rm"
  let conteudo = fs.readFileSync(abs);
  // Texto que o git guarda com LF: desfaz a conversao do autocrlf.
  if (indice === 'i/lf' || indice === 'i/none') {
    conteudo = Buffer.from(conteudo.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
  }
  const hash = crypto.createHash('sha256').update(conteudo).digest('hex');
  linhas.push(`${hash}  ${caminho}`);
}
const texto = `${linhas.join('\n')}\n`;

const destino = path.join(root, SAIDA);
if (process.argv.includes('--check')) {
  const atual = fs.existsSync(destino) ? fs.readFileSync(destino, 'utf8').replace(/\r\n/g, '\n') : '';
  if (atual !== texto) {
    console.error(`${SAIDA} esta defasado. Rode "npm run checksums" e faca commit do resultado.`);
    const antes = new Set(atual.split('\n'));
    const depois = new Set(texto.split('\n'));
    for (const l of depois) if (l && !antes.has(l)) console.error(`  + ${l}`);
    for (const l of antes) if (l && !depois.has(l)) console.error(`  - ${l}`);
    process.exit(1);
  }
  console.log(`${SAIDA} confere (${linhas.length} arquivos).`);
} else {
  fs.writeFileSync(destino, texto);
  console.log(`${SAIDA} regravado (${linhas.length} arquivos).`);
}
