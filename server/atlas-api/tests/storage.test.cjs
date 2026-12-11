'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createStorage, deliveryHeaders } = require('../src/storage.cjs');

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ITEM = '33333333-3333-4333-8333-333333333333';

function fakeDatabase({ active = true, allowed = true } = {}) {
  const queries = [];
  const client = {
    async query(sql) {
      queries.push(sql);
      if (sql.includes('atlas_v2_is_active_user')) return { rows: [{ active }], rowCount: 1 };
      return { rows: [{ allowed }], rowCount: 1 };
    },
  };
  return { queries, transaction: async (callback) => callback(client), pool: { query: async () => ({ rows: [], rowCount: 0 }) } };
}

function uploadRequest(headers, body = 'conteudo') {
  const req = Readable.from([Buffer.from(body)]);
  req.headers = headers;
  return req;
}

test('somente tipos seguros abrem inline; o resto vira anexo', () => {
  assert.match(deliveryHeaders('image/png', 'a/b/foto.png')['Content-Disposition'], /^inline/);
  assert.match(deliveryHeaders('application/pdf', 'a/b/doc.pdf')['Content-Disposition'], /^inline/);
  const html = deliveryHeaders('text/html', 'a/b/pagina.html');
  assert.equal(html['Content-Type'], 'application/octet-stream');
  assert.match(html['Content-Disposition'], /^attachment/);
  assert.match(html['Content-Security-Policy'], /sandbox/);
  const svg = deliveryHeaders('image/svg+xml', 'a/b/x.svg');
  assert.equal(svg['Content-Type'], 'application/octet-stream');
  assert.match(svg['Content-Disposition'], /^attachment/);
  const docx = deliveryHeaders('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a/b/x.docx');
  assert.match(docx['Content-Disposition'], /^attachment/);
  assert.equal(docx['X-Content-Type-Options'], 'nosniff');
  assert.equal(deliveryHeaders('lixo<script>', 'a/b/x')['Content-Type'], 'application/octet-stream');
  assert.doesNotMatch(deliveryHeaders('text/plain', 'a/b/x"; y.txt')['Content-Disposition'], /x"; y/);
});

test('anexo do chat so pode ser enviado ou sobrescrito no proprio diretorio', async () => {
  const database = fakeDatabase();
  const storage = createStorage(database, { filesRoot: '/tmp/atlas' });
  assert.equal(await storage.canUseObject(ME, 'atlas-chat', `${ITEM}/${OTHER}/arquivo.pdf`, 'upload'), false);
  assert.equal(database.queries.length, 0);
  assert.equal(await storage.canUseObject(ME, 'atlas-chat', `${ITEM}/${ME}/arquivo.pdf`, 'upload'), true);
  assert.equal(await storage.canUseObject(ME, 'atlas-chat', `${ITEM}/${OTHER}/arquivo.pdf`, 'view'), true);
});

test('foto de perfil fica restrita a um arquivo de imagem na pasta da pessoa', async () => {
  const storage = createStorage(fakeDatabase(), { filesRoot: '/tmp/atlas' });
  assert.equal(await storage.canUseObject(ME, 'atlas-avatares', `${ME}/1700000000000.jpg`, 'upload'), true);
  assert.equal(await storage.canUseObject(ME, 'atlas-avatares', `${ME}/sub/pasta/x.jpg`, 'upload'), false);
  assert.equal(await storage.canUseObject(ME, 'atlas-avatares', `${ME}/pagina.html`, 'upload'), false);
  assert.equal(await storage.canUseObject(ME, 'atlas-avatares', `${OTHER}/x.jpg`, 'upload'), false);
});

test('conta pendente nao envia arquivos', async () => {
  const storage = createStorage(fakeDatabase({ active: false }), { filesRoot: '/tmp/atlas' });
  const req = uploadRequest({ 'x-atlas-bucket': 'atlas-chat', 'x-atlas-path': `${ITEM}/${ME}/a.txt`, 'x-atlas-content-type': 'text/plain' });
  await assert.rejects(storage.upload(req, {}, { user: { id: ME } }), { status: 403 });
});

test('tipos ativos sao recusados no envio', async () => {
  const storage = createStorage(fakeDatabase(), { filesRoot: '/tmp/atlas' });
  for (const type of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/javascript']) {
    const req = uploadRequest({ 'x-atlas-bucket': 'atlas-chat', 'x-atlas-path': `${ITEM}/${ME}/a.bin`, 'x-atlas-content-type': type });
    await assert.rejects(storage.upload(req, {}, { user: { id: ME } }), { status: 415 });
  }
});

test('foto com conteudo que nao e imagem e recusada', async () => {
  const storage = createStorage(fakeDatabase(), { filesRoot: '/tmp/atlas' });
  const req = uploadRequest({ 'x-atlas-bucket': 'atlas-avatares', 'x-atlas-path': `${ME}/1.jpg`, 'x-atlas-content-type': 'image/jpeg' }, '<html>');
  await assert.rejects(storage.upload(req, {}, { user: { id: ME } }), { status: 415 });
});
