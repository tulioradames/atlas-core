// Regressoes da revisao de frontend: cada bloco extrai a funcao REAL de
// js/v2.js (ou o trecho de service-worker.js) e testa o comportamento.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'js', 'v2.js'), 'utf8').replace(/\r\n/g, '\n');
const sw = fs.readFileSync(path.join(root, 'service-worker.js'), 'utf8').replace(/\r\n/g, '\n');

function extract(name) {
  const marker = new RegExp(`\\n  (?:async )?function ${name}\\(`);
  const match = marker.exec(app);
  assert(match, `Função ${name} não encontrada em js/v2.js.`);
  const start = match.index + 1;
  const end = app.indexOf('\n  }\n', start);
  assert(end > start, `Fim de ${name} não encontrado.`);
  return app.slice(start, end + 4);
}

function build(names, deps = {}, exportName = names[names.length - 1]) {
  const keys = Object.keys(deps);
  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${names.map(extract).join('\n')}\nreturn ${exportName};`)(...keys.map((key) => deps[key]));
}

// 1. Duplicar item nao copia anexos persistidos (mesmo fileId do original).
{
  let counter = 0;
  const duplicateItemTree = build(['parseImageValue', 'rawAttachmentIsDurable', 'stripDurableAttachmentValues', 'duplicateItemTree'], {
    deepClone: (value) => JSON.parse(JSON.stringify(value)),
    id: (prefix) => `${prefix}-${++counter}`,
  });
  const source = {
    id: 'i1', name: 'Poste', parentId: null,
    values: {
      foto: [{ attachmentId: 'a1', fileId: 'F1', name: 'x.jpg' }, { url: 'https://exemplo/link.jpg' }],
      doc: JSON.stringify([{ fileId: 'F2', name: 'y.pdf' }]),
      texto: 'mantido',
    },
    subitems: [{ id: 's1', name: 'Sub', parentId: 'i1', values: { foto: [{ attachment_id: 'a3', file_id: 'F3' }] }, subitems: [] }],
  };
  const stats = { stripped: 0 };
  const copy = duplicateItemTree(source, null, true, { attachmentColumnIds: new Set(['foto', 'doc']), stats });
  assert.equal(copy.name, 'Poste - cópia');
  assert.notEqual(copy.id, 'i1');
  assert.deepEqual(copy.values.foto, [{ url: 'https://exemplo/link.jpg' }]);
  assert.equal(copy.values.doc, '');
  assert.equal(copy.values.texto, 'mantido');
  assert.deepEqual(copy.subitems[0].values.foto, []);
  assert.equal(stats.stripped, 3);
  assert.equal(source.values.foto.length, 2, 'O original não pode ser alterado.');
}

// 1b. Lixeira do Drive ignora fileId ainda referenciado fora do escopo excluido.
{
  const boards = [{ board: { columns: [{ id: 'foto', type: 'image' }], groups: [{ items: [
    { id: 'orig', values: { foto: [{ fileId: 'F1' }] }, subitems: [] },
    { id: 'copia', values: { foto: [{ fileId: 'F1' }, { fileId: 'F9' }] }, subitems: [] },
  ] }] } }];
  const filter = build(['parseImageValue', 'attachmentFileReferences', 'withoutSharedAttachmentFiles'], {
    allBoards: () => boards,
    normalizeImageEntries: (value) => (Array.isArray(value) ? value : []).map((entry) => ({ fileId: entry.fileId || '' })),
  });
  const rows = [{ file_id: 'F1' }, { file_id: 'F9' }];
  assert.deepEqual(filter(rows, new Set(['copia::foto'])), [{ file_id: 'F9' }]);
  assert.deepEqual(filter(rows, new Set(['copia::foto', 'orig::foto'])), rows);
}

// 7/15. KMZ: vinculo por indice de linha, chaves reservadas e limite do .kml.
{
  assert(app.includes('(mainType && parentIndex >= 0 ? createdByRowIndex.get(parentIndex) : null)'), 'Subitem do KMZ precisa ir para o pai da linha planejada.');
  const kmz = fs.readFileSync(path.join(root, 'js', 'kmz-import.js'), 'utf8');
  assert(kmz.includes("RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])") && kmz.includes('RESERVED_KEYS.has(key)'), 'Chave __proto__ precisa ser ignorada.');
  assert(kmz.includes("new TextDecoder('windows-1252')") && kmz.includes('O arquivo KML precisa estar em UTF-8'), 'KML fora de UTF-8 precisa de mensagem amigável.');
  assert(kmz.includes("O arquivo KML ultrapassa o limite de 20 MB."), 'Limite de 20 MB também vale para .kml.');
}

// 8. "0,500" e 0,5 (virgula unica e sempre decimal).
{
  const parseImportNumber = build(['parseImportNumber']);
  assert.equal(parseImportNumber('0,500'), 0.5);
  assert.equal(parseImportNumber('1,250'), 1.25);
  assert.equal(parseImportNumber('1.234,56'), 1234.56);
  assert.equal(parseImportNumber('1,234,567'), 1234567);
  assert.equal(parseImportNumber('12'), 12);
}

// 15. Numeros de formula sem notacao exponencial.
{
  const literal = build(['formulaNumberLiteral']);
  for (const value of [1e-7, -2.5e-9, 0.1, 42, 1e21]) {
    const text = literal(value);
    assert(!/e/i.test(text), `${value} virou ${text}`);
    assert.equal(Number(text), value);
  }
  assert(app.includes("(typeof result === 'number' ? formulaNumberLiteral(result) : String(result))"), 'ERRO de agregação não pode virar 0.');
}

// 2. Falha de sincronizacao: fila marcada, nova tentativa com espera crescente.
{
  const timers = [];
  const runtime = { remoteSyncQueued: true, remoteSyncFailures: 1 };
  let scheduled = 0;
  const retry = build(['scheduleRemoteSyncRetry'], {
    runtime,
    REMOTE_SYNC_RETRY_LIMIT: 8,
    navigator: { onLine: true },
    setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; },
    clearTimeout: () => {},
    scheduleRemoteSync: () => { scheduled += 1; },
  });
  retry();
  assert.equal(timers[0].delay, 2000);
  runtime.remoteSyncFailures = 3; retry();
  assert.equal(timers[1].delay, 8000);
  runtime.remoteSyncFailures = 9; retry();
  assert.equal(timers.length, 2, 'Depois do limite não agenda mais (o evento online ainda tenta).');
  timers[1].fn();
  assert.equal(scheduled, 1);
  const sync = extract('syncRemoteData');
  assert(/catch \(error\) \{[\s\S]*runtime\.remoteSyncQueued = true;[\s\S]*runtime\.remoteSyncFailedPending = true;/.test(sync), 'Falha de sync precisa marcar a fila.');
  assert(/preserveUnsyncedRecovery\(pendingRecoveryDiff\(changes, removals, previous\)\)/.test(sync), 'O diff pendente precisa ir para a recuperação local.');
  const refresh = extract('refreshRemoteApplication');
  assert(/if \(runtime\.remoteSyncFailedPending && runtime\.remoteReady\) \{\s*runtime\.remoteRefreshQueued = true;\s*return;/.test(refresh), 'Recarga do servidor não pode sobrescrever diff pendente.');
  assert(/\|\| runtime\.itemValueRpcInFlight > 0/.test(extract('hasUnsavedWork')), 'RPC de valor em voo precisa contar como trabalho não salvo.');
}

// 2b. Recuperacao: diff guardado so com a linha de base das chaves alteradas.
{
  const pending = build(['pendingRecoveryDiff'], { remoteKey: (table, row) => String(row.id) });
  const result = pending({ t: [{ id: 'a', v: 2 }] }, { t: ['b'] }, { t: [{ id: 'a', v: 1 }, { id: 'b' }, { id: 'c' }] });
  assert.deepEqual(result.previous.t.map((row) => row.id), ['a', 'b']);
}

// 5. Calendario desktop em UTC e "hoje" pela data local.
{
  const calendar = extract('renderCalendar');
  assert(calendar.includes('Date.UTC(month.getFullYear(), month.getMonth(), gridStartDay + index)'), 'Dias da grade precisam ser UTC.');
  assert(!calendar.includes("new Date().toISOString().slice(0, 10)"), 'Hoje não pode vir de toISOString (UTC).');
}

// 6/12. Confirmacoes e acessibilidade.
{
  assert(app.includes("'viewer-remove': () => askRemoveViewerImage(target)"), 'Remover anexo precisa de confirmação.');
  assert(app.includes("'delete-column': () => { void openDeleteColumnModal(target.dataset.columnId); }"), 'Excluir coluna precisa de confirmação.');
  assert(app.includes("'overlay-backdrop': requestDismissOverlay"), 'Clique fora precisa conferir dados digitados.');
  assert(extract('toast').includes("if (error) entry.setAttribute('role', 'alert');"), 'Erro precisa ser role=alert.');
  assert(extract('toast').includes('if (!error) setTimeout(() => entry.remove(), 2600);'), 'Erro deve persistir até ser fechado.');
  assert(extract('openModal').includes('aria-labelledby="atlas-v2-overlay-title"'), 'Modal sem aria-labelledby.');
}

// 10. Service worker so grava a casca do app como ./index.html.
{
  const match = sw.match(/const isAppShell = (\/.*\/)\.test\(url\.pathname\);/);
  assert(match, 'isAppShell não encontrado no service worker.');
  // eslint-disable-next-line no-eval
  const shell = eval(match[1]);
  assert(shell.test('/') && shell.test('/atlas/') && shell.test('/index.html'));
  assert(!shell.test('/manual.html') && !shell.test('/formularios/abc') && !shell.test('/v2.html'));
  assert(sw.includes("if (url.pathname.includes('/atlas-api/')) return;"), 'API não pode passar pelo cache.');
  assert(/response\.ok && isAppShell/.test(sw));
}

// 11. Abrir original / Baixar: link legado do servidor de arquivos vira link
// com validade pedido na hora (acao 'link'); falha de permissao nao cai no legado.
{
  const legacyId = build(['atlasFilesLegacyLinkId']);
  assert.equal(legacyId('https://atlas.example/arquivos/f/0123456789abcdef0123456789abcdef/0123456789abcdef0123456789abcdef'), '0123456789abcdef0123456789abcdef');
  assert.equal(legacyId('https://atlas.example/arquivos/f/abc123/0123456789abcdef0123456789abcdef?exp=999'), '');
  assert.equal(legacyId('https://drive.google.com/file/d/abc/view'), '');
  assert.equal(legacyId(''), '');

  async function run({ result, error, connection = { id: 'c1', appScriptUrl: 'https://atlas.example/arquivos/conector', type: 'local' }, download = false }) {
    const opened = [];
    const popup = { closed: false, location: { href: '' }, close() { this.closed = true; } };
    const calls = [];
    const toasts = [];
    const open = build(['atlasFilesLegacyLinkId', 'openFreshOriginalLink'], {
      viewerAttachment: () => ({ entry: { storageConnectionId: 'c1' }, context: { board: { id: 'b1' } } }),
      storageConnection: () => connection,
      storageForContext: () => null,
      storageType: (value) => value?.type || 'drive',
      runtime: { authClient: {} },
      window: { open: (url, ...rest) => { opened.push([url, ...rest]); return url === '' ? popup : null; } },
      callDriveConnector: async (_c, boardId, payload) => { calls.push({ boardId, ...payload }); if (error) throw new Error(error); return result; },
      toast: (message, isError) => toasts.push([message, isError]),
    }, 'openFreshOriginalLink');
    const stored = 'https://atlas.example/arquivos/f/abcdef123456/0123456789abcdef0123456789abcdef';
    await open({ getAttribute: () => stored, dataset: download ? { download: '1' } : {} });
    return { opened, popup, calls, toasts, stored };
  }
  (async () => {
    const ok = await run({ result: { success: true, url: 'https://atlas.example/arquivos/f/abcdef123456/sig?exp=1' } });
    assert.deepEqual(ok.calls, [{ boardId: 'b1', action: 'link', fileId: 'abcdef123456' }]);
    assert.equal(ok.popup.location.href, 'https://atlas.example/arquivos/f/abcdef123456/sig?exp=1');
    const dl = await run({ result: { success: true, url: 'https://atlas.example/arquivos/f/abcdef123456/sig?exp=1' }, download: true });
    assert.equal(dl.popup.location.href, 'https://atlas.example/arquivos/f/abcdef123456/sig?exp=1&baixar=1');
    const antigo = await run({ error: 'Acao desconhecida: link' });
    assert.equal(antigo.popup.location.href, antigo.stored, 'servico sem a acao link: usa o link gravado');
    const negado = await run({ error: 'Seu usuario nao possui permissao sobre este arquivo.' });
    assert.equal(negado.popup.closed, true);
    assert.equal(negado.popup.location.href, '', 'sem permissao nao cai no link legado');
    assert.equal(negado.toasts.length, 1);
    const drive = await run({ connection: { id: 'c1', appScriptUrl: 'https://script.google.com/x', type: 'drive' } });
    assert.equal(drive.calls.length, 0);
    assert.equal(drive.opened[0][0], drive.stored);
  })().catch((error) => { console.error(error); process.exit(1); });
  assert(/data-action="viewer-open-original"/.test(app), 'Abrir original sem pedido de link com validade.');
  assert(/'viewer-open-original': \(\) => \{ event\.preventDefault\(\); void openFreshOriginalLink\(target\); \}/.test(app));
}

// 12. Tela antiga "Redefinir acesso" (senha trocada com sessao comum, que a API
// recusa) saiu: ?recovery=1 e PASSWORD_RECOVERY levam ao fluxo por codigo.
{
  assert(!app.includes('atlas-v2-auth-reset-form') && !/function submitAuthReset\(/.test(app), 'Tela antiga de redefinição ainda existe.');
  assert(!app.includes("renderAuth('reset-password'"), 'Ainda há caminho para a tela antiga de redefinição.');
  assert(/event === 'PASSWORD_RECOVERY'\) \{\s*renderAuth\('forgot', LEGACY_RECOVERY_MESSAGE\)/.test(app));
  assert(/get\('recovery'\) === '1'\) \{[\s\S]{0,400}renderAuth\('forgot', LEGACY_RECOVERY_MESSAGE\)/.test(app));
}

// 13. Miniaturas, imagem do visualizador e PDF: link com validade pedido em
// lote (acao 'links'), cache ate perto de vencer, novo pedido se falhar e
// link gravado so com conector antigo.
{
  const legacy = (id) => `https://atlas.example/arquivos/f/${id}/0123456789abcdef0123456789abcdef`;
  class FakeImage {
    constructor() { this.dataset = {}; this.attrs = {}; this.isConnected = true; this.classList = { add: (c) => { this.broken = c; } }; }
    setAttribute(name, value) { this.attrs[name] = value; }
    getAttribute(name) { return this.attrs[name]; }
    closest() { return null; }
  }
  const calls = [];
  let timer = null;
  let reply = (fileIds) => ({ success: true, links: Object.fromEntries(fileIds.filter((id) => id !== 'semacesso1').map((id) => [id, { url: `https://atlas.example/arquivos/f/${id}/sig?exp=9`, expiresAt: new Date(Date.now() + 3600e3).toISOString() }])) });
  const runtime = { authClient: {}, remoteMode: true, freshFileLinks: new Map(), freshFileLinkQueue: new Map(), freshFileLinkTimer: null };
  const deps = {
    runtime,
    FRESH_LINK_PLACEHOLDER: 'data:placeholder', FRESH_LINK_MARGIN_MS: 5 * 60 * 1000, FRESH_LINK_BATCH: 2,
    HTMLImageElement: FakeImage,
    storageConnection: () => ({ id: 'c1', appScriptUrl: 'https://atlas.example/arquivos/conector', type: 'local' }),
    storageForContext: () => null,
    storageType: (c) => c.type,
    findBoard: () => ({ board: { id: 'b1' } }),
    attr: (v) => String(v),
    setTimeout: (fn) => { timer = fn; return 1; },
    console: { warn() {} },
    callDriveConnector: async (_c, boardId, payload) => { calls.push({ boardId, ...payload }); return reply(payload.fileIds); },
  };
  const api = build(['isUsableDriveFileId', 'driveFileId', 'imageUrlCandidates', 'atlasFilesLegacyLinkId', 'freshLinkConnection', 'cachedFreshFileLink',
    'freshFileLinkSource', 'imageElementAttributes', 'applyFreshFileLink', 'requestFreshFileLinks', 'flushFreshFileLinkQueue',
    'freshFileLinkUnavailable', 'queueFreshFileLink', 'retryFreshFileLink'], deps,
    '{ imageElementAttributes, queueFreshFileLink, retryFreshFileLink, flushFreshFileLinkQueue }');
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  (async () => {
    const source = api.imageElementAttributes({ thumbnailUrl: legacy('aaaaaa111111'), url: legacy('aaaaaa111111'), storageConnectionId: 'c1' }, 480);
    assert.equal(source.src, 'data:placeholder', 'link legado nao vai para o src');
    assert.match(source.attrs, /data-atlas-file-link="aaaaaa111111"/);
    assert(!source.fallbacks.includes('/arquivos/f/'), 'link legado nao fica nos fallbacks');
    const drive = api.imageElementAttributes({ thumbnailUrl: 'https://exemplo.test/foto.png' }, 480);
    assert.equal(drive.attrs, '');

    const elements = ['aaaaaa111111', 'bbbbbb222222', 'cccccc333333', 'semacesso1'].map((id) => {
      const element = new FakeImage(); element.dataset.atlasFileLink = id; element.dataset.atlasFileConnection = 'c1'; element.dataset.atlasFileLegacy = legacy(id); return element;
    });
    const twin = new FakeImage(); Object.assign(twin.dataset, elements[0].dataset);
    [...elements, twin].forEach((element) => api.queueFreshFileLink(element));
    assert.equal(calls.length, 0, 'pedido agrupado, nao um por imagem');
    timer(); await tick(); await tick();
    assert.equal(calls.length, 2, 'lote de 2 (FRESH_LINK_BATCH) para 4 arquivos distintos');
    assert.deepEqual(calls.flatMap((call) => call.fileIds).sort(), ['aaaaaa111111', 'bbbbbb222222', 'cccccc333333', 'semacesso1']);
    assert(calls.every((call) => call.action === 'links' && call.boardId === 'b1'));
    assert.match(elements[0].attrs.src, /exp=9$/);
    assert.equal(twin.attrs.src, elements[0].attrs.src, 'mesmo arquivo, um pedido');
    assert.equal(elements[3].dataset.atlasFileLinkState, 'falhou');
    assert.equal(elements[3].attrs.src, undefined, 'sem acesso nao cai no link legado');

    const again = api.imageElementAttributes({ thumbnailUrl: legacy('aaaaaa111111'), storageConnectionId: 'c1' }, 480);
    assert.match(again.src, /exp=9$/, 'cache reaproveitado');
    assert(api.retryFreshFileLink(elements[0]), 'link vencido pede de novo');
    assert(!api.retryFreshFileLink(elements[0]), 'so uma nova tentativa');
    timer(); await tick(); await tick();
    assert.equal(calls.length, 3);

    reply = () => { throw new Error('Acao desconhecida: links'); };
    deps.callDriveConnector = async () => reply();
    const old = new FakeImage(); Object.assign(old.dataset, { atlasFileLink: 'dddddd444444', atlasFileConnection: 'c1', atlasFileLegacy: legacy('dddddd444444') });
    api.queueFreshFileLink(old); timer(); await tick(); await tick();
    assert.equal(old.attrs.src, legacy('dddddd444444'), 'conector antigo: link gravado');
    assert.equal(old.dataset.atlasFileLinkState, 'legado');
    console.log('PASS links com validade no navegador: lote, cache, nova tentativa e conector antigo');
  })().catch((error) => { console.error(error); process.exit(1); });
  assert(/watchFreshFileLinks\(\);/.test(app) && /if \(retryFreshFileLink\(image\)\) return;/.test(app));
  assert(/mimeType !== 'application\/pdf' \? null : freshFileLinkSource\(previewUrl/.test(app), 'PDF do visualizador sem link com validade.');
}

console.log('PASS correções de frontend: anexos em cópias, sync pendente, importação, fórmulas, calendário, confirmações e service worker');
