'use strict';
// /connectors/authorize devolve ao servico de arquivos a pasta registrada na
// conexao autorizada, para que a "raiz do setor" nao venha do navegador.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// O servidor carrega pg/bcryptjs/nodemailer no topo; aqui nada disso e usado.
const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'pg') return { Pool: class {} };
  if (request === 'bcryptjs' || request === 'nodemailer') return {};
  return originalLoad.call(this, request, ...rest);
};
const { createAtlasServer } = require('../src/server.cjs');
Module._load = originalLoad;

const USER = '11111111-1111-4111-8111-111111111111';
const BOARD = '33333333-3333-4333-8333-333333333333';
const CONNECTION = '44444444-4444-4444-8444-444444444444';

async function start({ allowed = true, root = 'pasta-da-conexao', rootError = null } = {}) {
  const calls = [];
  const database = {
    async transaction(callback, userId) {
      return callback({
        async query(sql, values) {
          calls.push({ sql, values, userId });
          if (rootError) throw Object.assign(new Error('falha'), { code: rootError });
          return { rows: [{ root }] };
        },
      });
    },
  };
  const runtime = createAtlasServer({
    config: { allowedOrigins: new Set(), port: 0 },
    database,
    auth: { requireSession: async () => ({ user: { id: USER } }) },
    dataApi: { rpc: async (_user, name) => (name === 'atlas_v2_can_storage_action' ? allowed : null) },
    storage: {}, social: {}, help: {},
  });
  await new Promise((resolve) => runtime.server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${runtime.server.address().port}/atlas-api/v1/connectors/authorize`;
  const post = async (body) => {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  return { post, calls, close: () => new Promise((resolve) => runtime.server.close(resolve)) };
}

test('autorizado: devolve a pasta registrada na conexao, consultada como o proprio usuario', async () => {
  const api = await start();
  try {
    const result = await api.post({ boardId: BOARD, connectionId: CONNECTION, action: 'preview', rootFolderId: 'forjada' });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { allowed: true, rootFolderId: 'pasta-da-conexao' });
    assert.equal(api.calls.length, 1);
    assert.match(api.calls[0].sql, /atlas_v2_storage_connection_root/);
    assert.deepEqual(api.calls[0].values, [BOARD, CONNECTION, 'preview']);
    assert.equal(api.calls[0].userId, USER, 'roda com o contexto (RLS) do usuario');
  } finally { await api.close(); }
});

test('negado: nao revela a pasta nem consulta a conexao', async () => {
  const api = await start({ allowed: false });
  try {
    const result = await api.post({ boardId: BOARD, connectionId: CONNECTION, action: 'upload' });
    assert.equal(result.status, 403);
    assert.deepEqual(result.body, { allowed: false });
    assert.equal(api.calls.length, 0);
  } finally { await api.close(); }
});

test('sem conexao (teste de conexao nova): raiz nula', async () => {
  const api = await start();
  try {
    const result = await api.post({ action: 'testconnection' });
    assert.deepEqual(result.body, { allowed: true, rootFolderId: null });
    assert.equal(api.calls.length, 0);
  } finally { await api.close(); }
});

test('banco sem a 011: omite a raiz para o servico de arquivos manter o comportamento antigo', async () => {
  const api = await start({ rootError: '42883' });
  try {
    const result = await api.post({ boardId: BOARD, connectionId: CONNECTION, action: 'preview' });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { allowed: true });
  } finally { await api.close(); }
});
