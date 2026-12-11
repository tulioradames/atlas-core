'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
(async () => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-files-test-'));
  const permissions = [];
  // Pasta registrada em cada conexao, como a API devolve na autorizacao.
  // 'antiga' simula API sem a 011 (nao informa a raiz).
  const roots = { connection: 'raiz-real', recriada: 'raiz-real', outra: 'outra-raiz', reconfigurada: 'pasta-nova' };
  const api = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    res.setHeader('content-type', 'application/json');
    if (req.url.endsWith('/authorize')) {
      permissions.push(body.action);
      const allowed = ['upload','preview','delete_secure','restore_secure','move','testconnection'].includes(body.action);
      res.end(JSON.stringify(allowed && Object.hasOwn(roots, body.connectionId)
        ? { allowed, rootFolderId: roots[body.connectionId] } : { allowed }));
    } else res.end(JSON.stringify({ data: body.fileIds.map((file_id) => ({ file_id })) }));
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  const reserved = http.createServer();
  await new Promise((resolve) => reserved.listen(0, '127.0.0.1', resolve));
  const port = reserved.address().port;
  await new Promise((resolve) => reserved.close(resolve));
  const child = spawn(process.execPath, [path.join(__dirname, 'server.cjs')], {
    env: { ...process.env, ATLAS_PORTA: String(port), ATLAS_DADOS: data,
      ATLAS_API_URL: `http://127.0.0.1:${api.address().port}`,
      ATLAS_BASE_PUBLICA: `http://127.0.0.1:${port}`, ATLAS_SEGREDO_LINK: 'integration-test-only',
      ATLAS_ORIGENS: '', ATLAS_ALLOWED_ORIGINS: 'https://atlas-teste.example.workers.dev' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('exit', (code) => reject(Error(`service exited ${code}`))); });
    async function call(action, extra = {}) {
      const response = await fetch(`http://127.0.0.1:${port}/conector`, {
        method: 'POST', body: JSON.stringify({ action, authToken: 'test-session', boardId: 'board', connectionId: 'connection', rootFolderId: 'test', ...extra }),
      });
      return { status: response.status, body: await response.json() };
    }
    const uploaded = await call('upload', { nomeArquivo: 'test.txt', mimeType: 'text/plain', base64: Buffer.from('atlas').toString('base64') });
    assert.equal(uploaded.status, 200);
    const id = uploaded.body.fileId;
    const meta = path.join(data, 'blobs', id.slice(0, 2), `${id}.json`);
    for (const action of ['delete', 'undodelete', 'trash', 'restore']) {
      const result = await call(action, { fileIds: [id] });
      assert.equal(result.status, 200, JSON.stringify(result));
      assert.equal(JSON.parse(await fs.readFile(meta, 'utf8')).naLixeira, ['delete','trash'].includes(action));
    }
    const denied = await call('cleanup', { fileId: id, cleanupToken: 'wrong' });
    assert.equal(denied.status, 403);
    const cleaned = await call('cleanup', { fileId: id, cleanupToken: uploaded.body.cleanupToken });
    assert.equal(cleaned.status, 200);
    await assert.rejects(fs.access(meta));
    const unauthenticated = await call('upload', { authToken: '' });
    assert.equal(unauthenticated.status, 401);
    assert.deepEqual(permissions, ['upload','delete_secure','restore_secure','delete_secure','restore_secure','upload','upload']);
    console.log('PASS: upload, delete, restore, aliases, cleanup, token invalido e sessao obrigatoria');

    // Links: legado, com validade, vencido, adulterado e arquivo na lixeira.
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const image = await call('upload', { nomeArquivo: 'foto.png', mimeType: 'image/png', base64: png.toString('base64') });
    assert.equal(image.status, 200);
    const imageId = image.body.fileId;
    const legacy = await fetch(image.body.url);
    assert.equal(legacy.status, 200);
    assert.deepEqual(Buffer.from(await legacy.arrayBuffer()), png);
    const signed = await call('link', { fileId: imageId });
    assert.equal(signed.status, 200, JSON.stringify(signed));
    assert.match(signed.body.url, /\?exp=\d+$/);
    assert.equal((await fetch(signed.body.url)).status, 200);
    const tampered = signed.body.url.replace(/exp=(\d+)$/, (_, exp) => `exp=${Number(exp) + 1000}`);
    assert.equal((await fetch(tampered)).status, 403);
    const past = Math.floor(Date.now() / 1000) - 10;
    const pastSignature = crypto.createHmac('sha256', 'integration-test-only').update(`arquivo:${imageId}:${past}`).digest('hex').slice(0, 32);
    assert.equal((await fetch(`http://127.0.0.1:${port}/arquivos/f/${imageId}/${pastSignature}?exp=${past}`)).status, 410);
    assert.equal((await call('delete', { fileIds: [imageId] })).status, 200);
    assert.equal((await fetch(image.body.url)).status, 404, 'arquivo na lixeira nao e entregue pelo link legado');
    assert.equal((await fetch(signed.body.url)).status, 404, 'arquivo na lixeira nao e entregue pelo link novo');
    assert.equal((await call('preview', { fileId: imageId })).status, 404);
    assert.equal((await call('link', { fileId: imageId })).status, 404);
    assert.equal((await call('restore', { fileIds: [imageId] })).status, 200);
    assert.equal((await call('preview', { fileId: imageId })).status, 200);

    // CORS: sem ATLAS_ORIGENS vale ATLAS_ALLOWED_ORIGINS (origem do Worker).
    const foreign = await fetch(`http://127.0.0.1:${port}/conector`, { method: 'OPTIONS', headers: { Origin: 'https://atacante.example' } });
    assert.equal(foreign.headers.get('access-control-allow-origin'), null);
    const app = await fetch(`http://127.0.0.1:${port}/conector`, { method: 'OPTIONS', headers: { Origin: 'https://atlas-teste.example.workers.dev' } });
    assert.equal(app.headers.get('access-control-allow-origin'), 'https://atlas-teste.example.workers.dev');
    console.log('PASS: links com validade, link legado, lixeira e CORS restrito');

    // Raiz do setor: vem da API (pasta da conexao autorizada), nao do navegador.
    const forged = await call('upload', { nomeArquivo: 'raiz.png', mimeType: 'image/png', base64: png.toString('base64'), rootFolderId: 'forjada' });
    assert.equal(forged.status, 200);
    const rootId = forged.body.fileId;
    const rootMeta = JSON.parse(await fs.readFile(path.join(data, 'blobs', rootId.slice(0, 2), `${rootId}.json`), 'utf8'));
    assert.equal(rootMeta.raiz, 'raiz-real', 'upload grava a raiz confirmada pela API, nao a do navegador');
    assert.equal((await call('preview', { fileId: rootId, rootFolderId: 'qualquer' })).status, 200, 'mesma conexao: rootFolderId do navegador e ignorado');
    const otherSector = await call('preview', { fileId: rootId, connectionId: 'outra', rootFolderId: 'raiz-real' });
    assert.equal(otherSector.status, 403, 'outra conexao nao passa forjando o rootFolderId');
    assert.equal((await call('link', { fileId: rootId, connectionId: 'outra', rootFolderId: 'raiz-real' })).status, 403);
    assert.equal((await call('preview', { fileId: rootId, connectionId: 'recriada', rootFolderId: 'forjada' })).status, 200, 'conexao recriada com a mesma pasta continua abrindo');
    roots.connection = 'pasta-trocada';
    assert.equal((await call('preview', { fileId: rootId })).status, 200, 'conexao reconfigurada continua abrindo o que gravou');
    roots.connection = 'raiz-real';
    assert.equal((await call('delete', { fileIds: [rootId], connectionId: 'outra', rootFolderId: 'raiz-real' })).body.deleted.length, 0);
    assert.equal((await call('preview', { fileId: rootId, connectionId: 'antiga', rootFolderId: 'outra' })).status, 403, 'API sem a raiz: vale o valor antigo');
    assert.equal((await call('preview', { fileId: rootId, connectionId: 'antiga', rootFolderId: 'raiz-real' })).status, 200);
    console.log('PASS: raiz do setor confirmada pela API, conexao recriada/reconfigurada e API antiga');

    // Links em lote: so os permitidos, fora da lixeira e do mesmo setor.
    const batch = await call('links', { fileIds: [imageId, rootId, 'naoexiste123', '../x'] });
    assert.equal(batch.status, 200, JSON.stringify(batch));
    assert.deepEqual(Object.keys(batch.body.links).sort(), [imageId, rootId].sort());
    assert.match(batch.body.links[imageId].url, /\?exp=\d+$/);
    assert.ok(Date.parse(batch.body.links[imageId].expiresAt) > Date.now());
    assert.equal((await fetch(batch.body.links[imageId].url)).status, 200);
    assert.deepEqual(Object.keys((await call('links', { fileIds: [rootId], connectionId: 'outra', rootFolderId: 'raiz-real' })).body.links), []);
    assert.equal((await call('delete', { fileIds: [imageId] })).status, 200);
    assert.deepEqual(Object.keys((await call('links', { fileIds: [imageId] })).body.links), [], 'lixeira fica de fora');
    assert.equal((await call('links', { fileIds: Array.from({ length: 101 }, (_, i) => `arquivo${i}`) })).status, 400);
    console.log('PASS: links com validade em lote');
  } finally {
    child.kill();
    await new Promise((resolve) => child.exitCode !== null ? resolve() : child.once('exit', resolve));
    await new Promise((resolve) => api.close(resolve));
    await fs.rm(data, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
