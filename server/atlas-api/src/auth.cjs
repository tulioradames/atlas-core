'use strict';

const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { createMailer } = require('./mailer.cjs');
const { createRateLimiter, clientAddress, clientAddressOptions } = require('./rate-limit.cjs');
const {
  sha256,
  hmac,
  safeEqual,
  randomToken,
  bearerToken,
  sessionCookie,
  expiredSessionCookie,
  readJson,
  sendJson,
} = require('./security.cjs');

// Tentativas erradas por codigo antes de ele ser invalidado.
const MAX_CODE_ATTEMPTS = 6;
const RECOVERY_PASSWORD_WINDOW_MINUTES = 15;

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    email_confirmed_at: row.email_confirmed_at,
    created_at: row.created_at,
    user_metadata: { name: row.nome || row.user_metadata?.name || '' },
  };
}

function authError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function createAuth(database, config, dependencies = {}) {
  const maxAgeSeconds = config.sessionDays * 24 * 60 * 60;
  const mailer = dependencies.mailer || createMailer(config);
  const limiter = dependencies.limiter || createRateLimiter({ maxEntries: 10000 });
  const logger = dependencies.logger || console;
  const addressOptions = clientAddressOptions({
    trustedProxies: config.trustedProxies || new Set(),
    proxySecret: config.proxySecret,
  }, { warn: (...args) => (logger.warn || console.warn)(...args) });
  let dummyHash = null;

  function addressOf(req) {
    return clientAddress(req, addressOptions);
  }

  // Limite por IP e, quando informado, tambem por conta/e-mail: trocar de IP
  // nao libera novas tentativas contra a mesma conta.
  function enforceRate(req, action, maximum, windowMs, subject = '', subjectMaximum = maximum) {
    const ipKey = `ip:${sha256(addressOf(req)).slice(0, 20)}:${action}`;
    const ipAllowed = limiter.hit(ipKey, maximum, windowMs);
    const subjectAllowed = subject
      ? limiter.hit(`conta:${sha256(String(subject).toLowerCase()).slice(0, 20)}:${action}`, subjectMaximum, windowMs)
      : true;
    if (!ipAllowed || !subjectAllowed) throw authError('Muitas tentativas. Aguarde alguns minutos.', 429);
  }

  // Falhas por conta: contar TODA tentativa deixava qualquer pessoa travar a
  // conta de outra (inclusive Root) com poucas requisicoes. Agora so a falha
  // (senha ou codigo errado) conta; o teto geral por conta, mais alto, fica
  // em enforceRate.
  function failureKey(action, subject) {
    return `conta:${sha256(String(subject).toLowerCase()).slice(0, 20)}:${action}:falhas`;
  }
  function checkFailures(action, subject, maximum) {
    if (subject && !limiter.allows(failureKey(action, subject), maximum)) {
      throw authError('Muitas tentativas. Aguarde alguns minutos.', 429);
    }
  }
  function recordFailure(action, subject, maximum, windowMs) {
    if (subject) limiter.hit(failureKey(action, subject), maximum, windowMs);
  }

  // Hash descartavel usado quando a conta nao existe, para que o tempo de
  // resposta do login nao revele quais e-mails estao cadastrados.
  function placeholderHash() {
    if (!dummyHash) dummyHash = bcrypt.hash(randomToken(24), 12);
    return dummyHash;
  }

  async function createSession(client, account, req) {
    const token = randomToken(36);
    const expiresAt = new Date(Date.now() + maxAgeSeconds * 1000);
    const userAgentHash = sha256(req.headers['user-agent'] || '').slice(0, 32);
    const ipHash = sha256(addressOf(req)).slice(0, 32);
    const result = await client.query(
      `insert into public.atlas_sessions (user_id, token_hash, expires_at, user_agent_hash, ip_hash)
       values ($1, $2, $3, $4, $5) returning id`,
      [account.id, sha256(token), expiresAt, userAgentHash, ipHash],
    );
    return { token, expiresAt, id: result?.rows?.[0]?.id || null };
  }

  function sessionPayload(session, account) {
    const user = publicUser(account);
    return {
      access_token: session.token,
      expires_at: Math.floor(new Date(session.expiresAt).getTime() / 1000),
      user,
    };
  }

  async function sessionFromRequest(req, options = {}) {
    const token = bearerToken(req);
    if (!token) return null;
    const result = await database.pool.query(
      `select a.id, a.email, a.email_confirmed_at, a.status as account_status, a.created_at,
              s.id as session_id, s.expires_at
         from public.atlas_sessions s
         join public.atlas_accounts a on a.id = s.user_id
        where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now()
        limit 1`,
      [sha256(token)],
    );
    const row = result.rows[0];
    if (!row || row.account_status === 'blocked') return null;
    const profile = await readOwnProfile(row.id);
    if (!profile || profile.status === 'bloqueado') return null;
    Object.assign(row, { nome: profile.nome, role: profile.role, profile_status: profile.status });
    if (options.touch !== false) {
      void database.pool.query('update public.atlas_sessions set last_seen_at = now() where id = $1', [row.session_id]).catch(() => {});
    }
    return { token, user: publicUser(row), profile: row, sessionId: row.session_id, expiresAt: row.expires_at };
  }

  async function readOwnProfile(userId) {
    return database.transaction(async (client) => {
      const result = await client.query('select nome, role, status from public.atlas_profiles where id = $1', [userId]);
      return result.rows[0] || null;
    }, userId);
  }

  async function requireSession(req) {
    const session = await sessionFromRequest(req);
    if (session) return session;
    throw authError('Sessão ausente ou expirada. Entre novamente.', 401);
  }

  async function issueCode(client, email, purpose, payload = {}) {
    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = hmac(config.linkSecret, `${purpose}:${normalizeEmail(email)}:${code}`);
    await client.query(
      `update public.atlas_one_time_codes set consumed_at = now()
        where lower(email) = $1 and purpose = $2 and consumed_at is null`,
      [normalizeEmail(email), purpose],
    );
    await client.query(
      `insert into public.atlas_one_time_codes (user_id, email, purpose, code_hash, payload, expires_at)
       values ($1, $2, $3, $4, $5::jsonb, now() + interval '15 minutes')`,
      [payload.userId || null, normalizeEmail(email), purpose, codeHash, JSON.stringify(payload)],
    );
    return code;
  }

  // Devolve a linha do codigo quando ele confere, ou null quando nao confere.
  // Nao lanca erro de proposito: o chamador precisa deixar a transacao fazer
  // commit para que a tentativa errada fique registrada (um throw aqui faria
  // rollback do contador e o limite de tentativas nunca valeria).
  async function consumeCode(client, email, purpose, code) {
    const expected = hmac(config.linkSecret, `${purpose}:${normalizeEmail(email)}:${String(code || '')}`);
    const result = await client.query(
      `select * from public.atlas_one_time_codes
        where lower(email) = $1 and purpose = $2 and consumed_at is null and expires_at > now()
        order by created_at desc limit 1 for update`,
      [normalizeEmail(email), purpose],
    );
    const row = result.rows[0];
    if (!row) return null;
    if (Number(row.attempts) >= MAX_CODE_ATTEMPTS || !safeEqual(row.code_hash, expected)) {
      // Ao atingir o limite o codigo e invalidado (consumed_at sem "verified").
      await client.query(
        `update public.atlas_one_time_codes
            set attempts = attempts + 1,
                consumed_at = case when attempts + 1 >= $2 then now() else consumed_at end
          where id = $1`,
        [row.id, MAX_CODE_ATTEMPTS],
      );
      return null;
    }
    // A confirmacao e registrada explicitamente no payload. consumed_at sozinho
    // tambem marca codigos substituidos ou esgotados e nao prova confirmacao.
    await client.query(
      `update public.atlas_one_time_codes
          set consumed_at = now(), payload = coalesce(payload, '{}'::jsonb) || jsonb_build_object('verified', true)
        where id = $1`,
      [row.id],
    );
    return { ...row, payload: { ...(row.payload || {}), verified: true } };
  }

  async function login(req, res) {
    const body = await readJson(req, 64 * 1024);
    const email = normalizeEmail(body.email);
    enforceRate(req, 'login', 12, 15 * 60 * 1000, email, 60);
    checkFailures('login', email, 10);
    const password = String(body.password || '');
    if (!email || password.length < 8) throw authError('E-mail ou senha incorretos.', 401);
    const result = await database.pool.query(
      `select a.*
         from public.atlas_accounts a
        where lower(a.email) = $1 limit 1`,
      [email],
    );
    const account = result.rows[0];
    const hash = account?.password_hash || await placeholderHash();
    const matches = await bcrypt.compare(password, hash);
    const valid = Boolean(account?.password_hash) && matches;
    if (!valid) recordFailure('login', email, 10, 15 * 60 * 1000);
    if (!valid || account.status === 'blocked') {
      throw authError('E-mail ou senha incorretos.', 401);
    }
    const profile = await readOwnProfile(account.id);
    if (!profile || profile.status === 'bloqueado') throw authError('Acesso bloqueado. Fale com o administrador.', 403);
    Object.assign(account, { nome: profile.nome, role: profile.role, profile_status: profile.status });
    const session = await database.transaction((client) => createSession(client, account, req));
    sendJson(res, 200, { data: { session: sessionPayload(session, account), user: publicUser(account) }, error: null }, {
      'Set-Cookie': sessionCookie(session.token, maxAgeSeconds),
    });
  }

  async function signup(req, res) {
    enforceRate(req, 'signup', 5, 60 * 60 * 1000);
    const body = await readJson(req, 64 * 1024);
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');
    const name = String(body.options?.data?.nome || body.name || '').trim().slice(0, 120);
    if (!/^\S+@\S+\.\S+$/.test(email)) throw authError('E-mail invalido.');
    if (password.length < 8) throw authError('A senha precisa ter pelo menos 8 caracteres.');
    if (!name) throw authError('Informe seu nome.');
    const passwordHash = await bcrypt.hash(password, 12);
    const result = await database.transaction(async (client) => {
      const duplicate = await client.query('select 1 from public.atlas_accounts where lower(email) = $1', [email]);
      if (duplicate.rowCount) throw authError('Este e-mail ja foi cadastrado.', 409);
      const accountResult = await client.query(
        'select * from public.atlas_api_create_pending_account($1, $2, $3)',
        [email, passwordHash, name],
      );
      const account = accountResult.rows[0];
      const session = await createSession(client, { ...account, nome: name }, req);
      return { account: { ...account, nome: name }, session };
    });
    sendJson(res, 200, { data: { session: sessionPayload(result.session, result.account), user: publicUser(result.account) }, error: null }, {
      'Set-Cookie': sessionCookie(result.session.token, maxAgeSeconds),
    });
  }

  async function sendRecoveryCode(account) {
    try {
      const code = await database.transaction((client) => issueCode(client, account.email, 'recovery', { userId: account.id }));
      await mailer.sendCode({ to: account.email, code, purpose: 'recovery' });
    } catch (error) {
      logger.error('[atlas-api] falha ao enviar codigo de recuperacao', error?.message || error);
    }
  }

  // A resposta e identica (conteudo e tempo) exista ou nao a conta: o codigo e
  // gerado e enviado em segundo plano. Falhas de SMTP ficam apenas no log.
  async function requestRecovery(req, res) {
    const body = await readJson(req, 32 * 1024);
    const email = normalizeEmail(body.email);
    enforceRate(req, 'recovery', 5, 60 * 60 * 1000);
    if (mailer.enabled === false) {
      throw Object.assign(new Error('O servidor de e-mail do Atlas ainda nao esta configurado.'), {
        status: 503,
        publicMessage: 'O envio de e-mail do Atlas está indisponível. Entre em contato com o administrador.',
      });
    }
    const accountResult = await database.pool.query('select id, email from public.atlas_accounts where lower(email) = $1 limit 1', [email]);
    const account = accountResult.rows[0];
    // Limite por e-mail (3/h) descarta o envio em silencio: a resposta segue
    // identica, para nao revelar a conta nem virar erro para quem pediu.
    const withinEmailLimit = email ? limiter.hit(`conta:${sha256(email).slice(0, 20)}:recovery`, 3, 60 * 60 * 1000) : false;
    if (account && withinEmailLimit) void sendRecoveryCode(account);
    sendJson(res, 200, { data: {}, error: null });
  }

  async function verifyOtp(req, res) {
    const body = await readJson(req, 32 * 1024);
    const email = normalizeEmail(body.email);
    enforceRate(req, 'verify', 12, 15 * 60 * 1000, email, 40);
    checkFailures('verify', email, 12);
    const purpose = String(body.type || '');
    if (!['recovery', 'email_change'].includes(purpose)) throw authError('Tipo de código inválido.');
    const result = await database.transaction(async (client) => {
      const code = await consumeCode(client, email, purpose, body.token);
      // Retorna (em vez de lancar) para que o commit grave a tentativa errada.
      if (!code) return { invalid: true };
      if (purpose === 'recovery') {
        const accountResult = await client.query('select * from public.atlas_accounts where id = $1', [code.user_id]);
        const account = accountResult.rows[0];
        if (!account) throw authError('Conta não encontrada.', 404);
        // O codigo chegou nesse e-mail: a posse do endereco esta comprovada.
        await client.query('update public.atlas_accounts set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = $1', [account.id]);
        const session = await createSession(client, account, req);
        // Marca a sessao aberta pelo codigo: so ela pode trocar a senha sem
        // informar a senha atual, e apenas por alguns minutos.
        await client.query(
          `update public.atlas_one_time_codes
              set payload = payload || jsonb_build_object('recoverySessionId', $2::text)
            where id = $1`,
          [code.id, String(session.id || '')],
        );
        return { account, session };
      }
      const pairId = String(code.payload?.pairId || '');
      const newEmail = normalizeEmail(code.payload?.newEmail);
      const userId = code.user_id;
      const pair = await client.query(
        `select count(distinct lower(email))::integer as total from public.atlas_one_time_codes
          where user_id = $1 and purpose = 'email_change' and payload->>'pairId' = $2
            and payload->>'verified' = 'true'`,
        [userId, pairId],
      );
      if (pairId && pair.rows[0]?.total >= 2 && newEmail) {
        const duplicate = await client.query('select 1 from public.atlas_accounts where lower(email) = $1 and id <> $2', [newEmail, userId]);
        if (duplicate.rowCount) throw authError('Já existe uma conta com esse e-mail.', 409);
        await client.query('update public.atlas_accounts set email = $1, email_confirmed_at = now(), updated_at = now() where id = $2', [newEmail, userId]);
        await client.query('update public.atlas_profiles set email = $1, updated_at = now() where id = $2', [newEmail, userId]);
      }
      return {};
    });
    if (result.invalid) recordFailure('verify', email, 12, 15 * 60 * 1000);
    if (result.invalid) throw authError('Código incorreto ou vencido.', 400);
    sendJson(res, 200, { data: result.session ? { session: sessionPayload(result.session, result.account), user: publicUser(result.account) } : {}, error: null }, result.session ? {
      'Set-Cookie': sessionCookie(result.session.token, maxAgeSeconds),
    } : {});
  }

  // Troca de senha exige a senha atual, exceto na sessao recem-aberta por um
  // codigo de recuperacao (fluxo "esqueci a senha"), valida por poucos minutos
  // e por uma unica troca.
  async function authorizePasswordChange(client, session, currentPassword) {
    const recovery = await client.query(
      `select id from public.atlas_one_time_codes
        where user_id = $1 and purpose = 'recovery'
          and payload->>'recoverySessionId' = $2
          and payload->>'passwordChangedAt' is null
          and consumed_at > now() - ($3::text || ' minutes')::interval
        order by consumed_at desc limit 1 for update`,
      [session.user.id, String(session.sessionId || ''), RECOVERY_PASSWORD_WINDOW_MINUTES],
    );
    if (recovery.rows[0]) {
      await client.query(
        `update public.atlas_one_time_codes
            set payload = payload || jsonb_build_object('passwordChangedAt', now()::text)
          where id = $1`,
        [recovery.rows[0].id],
      );
      return;
    }
    if (typeof currentPassword !== 'string' || !currentPassword) {
      throw authError('Informe a senha atual para definir uma nova senha.', 400);
    }
    const account = await client.query('select password_hash from public.atlas_accounts where id = $1', [session.user.id]);
    const hash = account.rows[0]?.password_hash;
    const valid = await bcrypt.compare(currentPassword, hash || await placeholderHash());
    if (!hash || !valid) throw authError('A senha atual está incorreta.', 403);
  }

  async function updateUser(req, res) {
    const session = await requireSession(req);
    const body = await readJson(req, 64 * 1024);
    if (body.password !== undefined) {
      enforceRate(req, 'password-change', 10, 15 * 60 * 1000, session.user.id, 6);
      const password = String(body.password || '');
      if (password.length < 8) throw authError('A senha precisa ter pelo menos 8 caracteres.');
      const hash = await bcrypt.hash(password, 12);
      await database.transaction(async (client) => {
        await authorizePasswordChange(client, session, body.current_password);
        await client.query('update public.atlas_accounts set password_hash = $1, updated_at = now() where id = $2', [hash, session.user.id]);
        await client.query('update public.atlas_sessions set revoked_at = now() where user_id = $1 and id <> $2', [session.user.id, session.sessionId]);
      });
      return sendJson(res, 200, { data: { user: session.user }, error: null });
    }
    if (body.email !== undefined) {
      enforceRate(req, 'email-change', 4, 60 * 60 * 1000, session.user.id, 4);
      const newEmail = normalizeEmail(body.email);
      if (!/^\S+@\S+\.\S+$/.test(newEmail) || newEmail === normalizeEmail(session.user.email)) throw authError('Informe um e-mail novo e válido.');
      const pairId = randomToken(16);
      const codes = await database.transaction(async (client) => ({
        current: await issueCode(client, session.user.email, 'email_change', { userId: session.user.id, pairId, newEmail }),
        next: await issueCode(client, newEmail, 'email_change', { userId: session.user.id, pairId, newEmail }),
      }));
      await Promise.all([
        mailer.sendCode({ to: session.user.email, code: codes.current, purpose: 'email_change', newEmail }),
        mailer.sendCode({ to: newEmail, code: codes.next, purpose: 'email_change', newEmail }),
      ]);
      return sendJson(res, 200, { data: { user: session.user }, error: null });
    }
    throw authError('Nenhuma alteração foi informada.');
  }

  async function getSession(req, res) {
    const session = await sessionFromRequest(req);
    sendJson(res, 200, { data: { session: session ? sessionPayload(session, session.user) : null }, error: null });
  }

  async function logout(req, res) {
    const token = bearerToken(req);
    if (token) await database.pool.query('update public.atlas_sessions set revoked_at = now() where token_hash = $1', [sha256(token)]);
    sendJson(res, 200, { data: {}, error: null }, { 'Set-Cookie': expiredSessionCookie() });
  }

  return {
    login,
    signup,
    requestRecovery,
    verifyOtp,
    updateUser,
    getSession,
    logout,
    requireSession,
    sessionFromRequest,
    consumeCode,
    issueCode,
    normalizeEmail,
    publicUser,
  };
}

module.exports = { createAuth, normalizeEmail, publicUser, MAX_CODE_ATTEMPTS };
