'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { Readable } = require('node:stream');

// bcryptjs/nodemailer podem nao estar instalados no ambiente de teste; o
// comportamento testado aqui nao depende deles.
const fakeBcrypt = {
  async hash(value) { return `hash:${value}`; },
  async compare(value, hash) { return hash === `hash:${value}`; },
};
const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'bcryptjs') return fakeBcrypt;
  if (request === 'nodemailer') return { createTransport: () => ({ sendMail: async () => ({}), verify: async () => true }) };
  return originalLoad.call(this, request, ...rest);
};
const { createAuth, MAX_CODE_ATTEMPTS } = require('../src/auth.cjs');
const { createRateLimiter, clientAddress, clientAddressOptions } = require('../src/rate-limit.cjs');
Module._load = originalLoad;

const USER = '11111111-1111-4111-8111-111111111111';

// Banco em memoria com semantica de transacao: um throw dentro do callback
// desfaz tudo, como em db.cjs.
function fakeDatabase() {
  const state = {
    codes: [],
    accounts: [{ id: USER, email: 'pessoa@example.test', password_hash: 'hash:senha-antiga', status: 'active' }],
    sessions: [],
  };
  let sequence = 0;
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const now = () => new Date().toISOString();
  function query(sql, params = []) {
    const text = sql.replace(/\s+/g, ' ').trim();
    if (text.startsWith('select * from public.atlas_one_time_codes')) {
      const rows = state.codes.filter((row) => row.email === params[0] && row.purpose === params[1]
        && !row.consumed_at && row.expires_at > Date.now()).sort((a, b) => b.seq - a.seq).slice(0, 1);
      return { rows: clone(rows), rowCount: rows.length };
    }
    if (text.startsWith('update public.atlas_one_time_codes set consumed_at = now() where lower(email)')) {
      state.codes.filter((row) => row.email === params[0] && row.purpose === params[1] && !row.consumed_at)
        .forEach((row) => { row.consumed_at = now(); });
      return { rows: [], rowCount: 0 };
    }
    if (text.startsWith('insert into public.atlas_one_time_codes')) {
      state.codes.push({ id: `c${++sequence}`, seq: sequence, user_id: params[0], email: params[1], purpose: params[2],
        code_hash: params[3], payload: JSON.parse(params[4]), attempts: 0, expires_at: Date.now() + 900000, consumed_at: null });
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('set attempts = attempts + 1')) {
      const row = state.codes.find((entry) => entry.id === params[0]);
      row.attempts += 1;
      if (row.attempts >= params[1]) row.consumed_at = now();
      return { rows: [], rowCount: 1 };
    }
    if (text.includes("jsonb_build_object('verified', true)")) {
      const row = state.codes.find((entry) => entry.id === params[0]);
      row.consumed_at = now();
      row.payload.verified = true;
      return { rows: [], rowCount: 1 };
    }
    if (text.includes("jsonb_build_object('recoverySessionId'")) {
      state.codes.find((entry) => entry.id === params[0]).payload.recoverySessionId = params[1];
      return { rows: [], rowCount: 1 };
    }
    if (text.includes("payload->>'recoverySessionId' = $2")) {
      const rows = state.codes.filter((row) => row.user_id === params[0] && row.purpose === 'recovery'
        && row.payload.recoverySessionId === params[1] && !row.payload.passwordChangedAt && row.consumed_at);
      return { rows: clone(rows), rowCount: rows.length };
    }
    if (text.includes("jsonb_build_object('passwordChangedAt'")) {
      state.codes.find((entry) => entry.id === params[0]).payload.passwordChangedAt = now();
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('select count(distinct lower(email))')) {
      const emails = new Set(state.codes.filter((row) => row.user_id === params[0] && row.purpose === 'email_change'
        && row.payload.pairId === params[1] && row.payload.verified === true).map((row) => row.email));
      return { rows: [{ total: emails.size }], rowCount: 1 };
    }
    if (text.startsWith('select 1 from public.atlas_accounts')) return { rows: [], rowCount: 0 };
    if (text.startsWith('update public.atlas_accounts set email_confirmed_at')) {
      const account = state.accounts.find((row) => row.id === params[0]);
      account.email_confirmed_at = account.email_confirmed_at || now();
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('update public.atlas_accounts set email')) {
      state.accounts.find((row) => row.id === params[1]).email = params[0];
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('update public.atlas_accounts set password_hash')) {
      state.accounts.find((row) => row.id === params[1]).password_hash = params[0];
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('select id, email from public.atlas_accounts where lower(email)')) {
      const rows = state.accounts.filter((row) => row.email === params[0]);
      return { rows: clone(rows), rowCount: rows.length };
    }
    if (text.startsWith('select a.* from public.atlas_accounts a where lower(a.email) = $1')) {
      const rows = state.accounts.filter((row) => row.email === params[0]);
      return { rows: clone(rows), rowCount: rows.length };
    }
    if (text.startsWith('select password_hash from public.atlas_accounts')) {
      const rows = state.accounts.filter((row) => row.id === params[0]);
      return { rows: clone(rows), rowCount: rows.length };
    }
    if (text.startsWith('select * from public.atlas_accounts where id')) {
      const rows = state.accounts.filter((row) => row.id === params[0]);
      return { rows: clone(rows), rowCount: rows.length };
    }
    if (text.startsWith('insert into public.atlas_sessions')) {
      const id = `s${++sequence}`;
      state.sessions.push({ id, user_id: params[0], token_hash: params[1] });
      return { rows: [{ id }], rowCount: 1 };
    }
    if (text.includes('from public.atlas_sessions s')) {
      const session = state.sessions.find((row) => row.token_hash === params[0]);
      if (!session) return { rows: [], rowCount: 0 };
      const account = state.accounts.find((row) => row.id === session.user_id);
      return { rows: [{ ...clone(account), account_status: account.status, session_id: session.id }], rowCount: 1 };
    }
    if (text.startsWith('select nome, role, status from public.atlas_profiles')) {
      return { rows: [{ nome: 'Pessoa', role: 'editor', status: 'ativo' }], rowCount: 1 };
    }
    if (text.startsWith('update public.atlas_profiles') || text.startsWith('update public.atlas_sessions')) return { rows: [], rowCount: 0 };
    throw new Error(`SQL inesperado no teste: ${text}`);
  }
  return {
    state,
    pool: { query: async (sql, params) => query(sql, params) },
    async transaction(callback) {
      const snapshot = clone({ codes: state.codes, accounts: state.accounts, sessions: state.sessions });
      try {
        return await callback({ query: async (sql, params) => query(sql, params) });
      } catch (error) {
        Object.assign(state, snapshot);
        throw error;
      }
    },
  };
}

function setup() {
  const database = fakeDatabase();
  const mails = [];
  // O par TCP dos testes (127.0.0.1) e o proxy confiavel: CF-Connecting-IP vale.
  const auth = createAuth(database, { sessionDays: 7, linkSecret: 'segredo-de-teste', trustedProxies: new Set(['127.0.0.1']) }, {
    mailer: { enabled: true, async sendCode(message) { mails.push(message); } },
    logger: { error() {} },
  });
  return { database, auth, mails };
}

let ipSequence = 0;
function request(body, headers = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  ipSequence += 1;
  req.headers = { 'cf-connecting-ip': `198.51.100.${ipSequence % 250}`, ...headers };
  req.socket = { remoteAddress: '127.0.0.1' };
  return req;
}
function response() {
  return { status: 0, body: null, headers: {}, setHeader(name, value) { this.headers[name] = value; },
    writeHead(status) { this.status = status; }, end(value) { this.body = JSON.parse(value); } };
}

test('codigo errado fica registrado e o limite invalida o codigo', async () => {
  const { database, auth } = setup();
  const code = await database.transaction((client) => auth.issueCode(client, 'pessoa@example.test', 'recovery', { userId: USER }));
  assert.match(code, /^\d{6}$/);
  const wrong = code === '000000' ? '111111' : '000000';
  for (let attempt = 1; attempt <= MAX_CODE_ATTEMPTS; attempt += 1) {
    await assert.rejects(auth.verifyOtp(request({ email: 'pessoa@example.test', type: 'recovery', token: wrong }), response()), { status: 400 });
    assert.equal(database.state.codes[0].attempts, attempt, 'a tentativa errada precisa sobreviver ao rollback');
  }
  assert.ok(database.state.codes[0].consumed_at, 'codigo esgotado deve ser invalidado');
  assert.notEqual(database.state.codes[0].payload.verified, true);
  await assert.rejects(auth.verifyOtp(request({ email: 'pessoa@example.test', type: 'recovery', token: code }), response()), { status: 400 });
  assert.equal(database.state.sessions.length, 0);
});

test('codigo correto abre sessao de recuperacao que troca a senha uma unica vez', async () => {
  const { database, auth } = setup();
  const code = await database.transaction((client) => auth.issueCode(client, 'pessoa@example.test', 'recovery', { userId: USER }));
  const res = response();
  await auth.verifyOtp(request({ email: 'pessoa@example.test', type: 'recovery', token: code }), res);
  const token = res.body.data.session.access_token;
  assert.ok(database.state.accounts[0].email_confirmed_at, 'o codigo recebido por e-mail confirma o endereco');
  await auth.updateUser(request({ password: 'nova-senha-1' }, { authorization: `Bearer ${token}` }), response());
  assert.equal(database.state.accounts[0].password_hash, 'hash:nova-senha-1');
  await assert.rejects(auth.updateUser(request({ password: 'nova-senha-2' }, { authorization: `Bearer ${token}` }), response()), { status: 400 });
});

test('sessao comum exige a senha atual para trocar a senha', async () => {
  const { database, auth } = setup();
  database.state.sessions.push({ id: 'comum', user_id: USER, token_hash: require('../src/security.cjs').sha256('tok') });
  const headers = { authorization: 'Bearer tok' };
  await assert.rejects(auth.updateUser(request({ password: 'nova-senha-1' }, headers), response()), { status: 400 });
  await assert.rejects(auth.updateUser(request({ password: 'nova-senha-1', current_password: 'errada!!' }, headers), response()), { status: 403 });
  assert.equal(database.state.accounts[0].password_hash, 'hash:senha-antiga');
  await auth.updateUser(request({ password: 'nova-senha-1', current_password: 'senha-antiga' }, headers), response());
  assert.equal(database.state.accounts[0].password_hash, 'hash:nova-senha-1');
});

test('codigo substituido por novo pedido nao conta como confirmacao da troca de e-mail', async () => {
  const { database, auth } = setup();
  const issuePair = (pairId) => database.transaction(async (client) => ({
    current: await auth.issueCode(client, 'pessoa@example.test', 'email_change', { userId: USER, pairId, newEmail: 'nova@example.test' }),
    next: await auth.issueCode(client, 'nova@example.test', 'email_change', { userId: USER, pairId, newEmail: 'nova@example.test' }),
  }));
  const first = await issuePair('par-1');
  // Confirma o atual do primeiro par; o segundo pedido invalida o outro codigo.
  await auth.verifyOtp(request({ email: 'pessoa@example.test', type: 'email_change', token: first.current }), response());
  await issuePair('par-1');
  assert.equal(database.state.accounts[0].email, 'pessoa@example.test');
  const second = await issuePair('par-2');
  await auth.verifyOtp(request({ email: 'nova@example.test', type: 'email_change', token: second.next }), response());
  assert.equal(database.state.accounts[0].email, 'pessoa@example.test', 'um codigo so nao basta');
  await auth.verifyOtp(request({ email: 'pessoa@example.test', type: 'email_change', token: second.current }), response());
  assert.equal(database.state.accounts[0].email, 'nova@example.test');
});

test('recuperacao responde igual para conta existente e inexistente', async () => {
  const { auth, mails } = setup();
  const known = response();
  const unknown = response();
  await auth.requestRecovery(request({ email: 'pessoa@example.test' }), known);
  await auth.requestRecovery(request({ email: 'ninguem@example.test' }), unknown);
  assert.deepEqual(known.body, unknown.body);
  assert.equal(known.status, unknown.status);
  for (let tick = 0; tick < 5 && !mails.length; tick += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(mails.length, 1);
});

test('limite por conta vale mesmo trocando de IP', async () => {
  const { auth } = setup();
  let blocked = 0;
  for (let attempt = 0; attempt < 14; attempt += 1) {
    try { await auth.verifyOtp(request({ email: 'pessoa@example.test', type: 'recovery', token: '123456' }), response()); }
    catch (error) { if (error.status === 429) blocked += 1; }
  }
  assert.ok(blocked >= 2);
});

test('X-Forwarded-For so vale vindo de proxy confiavel', () => {
  const spoof = { headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.9' }, socket: { remoteAddress: '203.0.113.7' } };
  assert.equal(clientAddress(spoof, new Set()), '203.0.113.7');
  const proxied = { headers: { 'x-forwarded-for': '1.2.3.4, 198.51.100.20' }, socket: { remoteAddress: '::ffff:10.0.0.2' } };
  assert.equal(clientAddress(proxied, new Set(['10.0.0.2'])), '198.51.100.20');
  assert.equal(clientAddress({ headers: { 'cf-connecting-ip': '198.51.100.30' }, socket: { remoteAddress: '10.0.0.2' } }, new Set(['10.0.0.2'])), '198.51.100.30');
  assert.equal(clientAddress({ headers: { 'cf-connecting-ip': '198.51.100.30' }, socket: { remoteAddress: '203.0.113.9' } }), '203.0.113.9',
    'CF-Connecting-IP de par nao confiavel e so um cabecalho');
});

test('IP do cliente vindo do Worker so vale com o segredo do proxy', () => {
  const options = { trustedProxies: new Set(), proxySecret: 'segredo-do-worker' };
  const viaWorker = (secret, ip = '198.51.100.40') => ({
    headers: { 'x-atlas-client-ip': ip, 'x-atlas-proxy-secret': secret, 'cf-connecting-ip': '104.16.0.1' },
    socket: { remoteAddress: '172.18.0.5' },
  });
  assert.equal(clientAddress(viaWorker('segredo-do-worker'), options), '198.51.100.40');
  assert.equal(clientAddress(viaWorker('errado'), options), '172.18.0.5');
  assert.equal(clientAddress(viaWorker('segredo-do-worker', 'nao-e-ip'), options), '172.18.0.5');
  assert.equal(clientAddress(viaWorker('qualquer'), { trustedProxies: new Set(), proxySecret: '' }), '172.18.0.5', 'sem segredo configurado nada e aceito');
});

test('sem configuracao: avisa e usa o X-Forwarded-For anexado pelo proxy de rede privada', () => {
  const warnings = [];
  const options = clientAddressOptions({ trustedProxies: '', proxySecret: '' }, { warn: (message) => warnings.push(message) });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /ATLAS_PROXY_SECRET/);
  const caddy = (peer) => ({ headers: { 'x-forwarded-for': '1.1.1.1, 198.51.100.50', 'cf-connecting-ip': '9.9.9.9' }, socket: { remoteAddress: peer } });
  assert.equal(clientAddress(caddy('172.18.0.5'), options), '198.51.100.50');
  assert.equal(clientAddress(caddy('203.0.113.7'), options), '203.0.113.7', 'par publico nao e proxy');
  const quiet = [];
  clientAddressOptions({ trustedProxies: '10.0.0.2', proxySecret: '' }, { warn: (message) => quiet.push(message) });
  assert.equal(quiet.length, 0);
});

test('login: so falha conta para o limite da conta; acerto nao trava ninguem', async () => {
  const { auth } = setup();
  for (let attempt = 0; attempt < 15; attempt += 1) {
    const res = response();
    await auth.login(request({ email: 'pessoa@example.test', password: 'senha-antiga' }), res);
    assert.equal(res.status, 200);
  }
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await assert.rejects(auth.login(request({ email: 'pessoa@example.test', password: 'senha-errada' }), response()), { status: 401 });
  }
  await assert.rejects(auth.login(request({ email: 'pessoa@example.test', password: 'senha-antiga' }), response()), { status: 429 });
});

test('recuperacao: limite por e-mail descarta o envio em silencio', async () => {
  const { auth, mails } = setup();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const res = response();
    await auth.requestRecovery(request({ email: 'pessoa@example.test' }), res);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { data: {}, error: null });
  }
  for (let tick = 0; tick < 20; tick += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(mails.length, 3);
});

test('limitador cheio remove entradas antigas em vez de bloquear todos', () => {
  let clock = 0;
  const limiter = createRateLimiter({ maxEntries: 3, now: () => clock });
  for (const key of ['a', 'b', 'c', 'd', 'e']) assert.equal(limiter.hit(key, 1, 1000), true);
  assert.ok(limiter.size() <= 3);
  assert.equal(limiter.hit('e', 1, 1000), false);
  clock = 2000;
  assert.equal(limiter.hit('e', 1, 1000), true);
});
