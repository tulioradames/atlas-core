'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_REQUEST_BYTES = 24 * 1024 * 1024 + 256 * 1024;
const MAX_IMAGES = 12;
const IMAGE_TYPES = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
});

function imageType(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return 'image/png';
  if (bytes.length >= 6 && ['GIF87a','GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return '';
}

function normalizeAddress(value) {
  let text = String(value || '').trim();
  if (/^::ffff:/i.test(text) && net.isIPv4(text.slice(7))) text = text.slice(7);
  return text.toLowerCase();
}

// Redes privadas/loopback: onde o Caddy (docker) aparece como par TCP.
const PRIVATE_NETWORKS = new net.BlockList();
[['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8], ['100.64.0.0', 10], ['169.254.0.0', 16]]
  .forEach(([address, prefix]) => PRIVATE_NETWORKS.addSubnet(address, prefix, 'ipv4'));
[['fc00::', 7], ['fe80::', 10]].forEach(([address, prefix]) => PRIVATE_NETWORKS.addSubnet(address, prefix, 'ipv6'));
PRIVATE_NETWORKS.addAddress('::1', 'ipv6');
function isPrivateAddress(value) {
  const address = normalizeAddress(value);
  const family = net.isIP(address);
  return family !== 0 && PRIVATE_NETWORKS.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

// Mesma regra de server/atlas-api/src/rate-limit.cjs (este servico roda em
// outro conteiner e nao enxerga aquele arquivo):
//   ATLAS_PROXY_SECRET          - segredo que o Worker manda em
//                                 X-Atlas-Proxy-Secret; so com ele vale
//                                 X-Atlas-Client-IP.
//   ATLAS_FORMS_TRUSTED_PROXIES - IPs de proxy (par TCP) cujo CF-Connecting-IP
//                                 e X-Forwarded-For valem.
//   ATLAS_FORMS_TRUST_PROXY=1   - legado: confia em qualquer par de rede
//                                 privada (com aviso).
// Sem nada disso: aviso alto e X-Forwarded-For anexado por par de rede
// privada (o Caddy), para nao juntar todo mundo num balde so.
function addressSettings(options, logger = console) {
  const configured = options.trustedProxies ?? process.env.ATLAS_FORMS_TRUSTED_PROXIES ?? '';
  const list = new Set((Array.isArray(configured) ? configured : String(configured).split(',')).map(normalizeAddress).filter((entry) => net.isIP(entry)));
  const proxySecret = String(options.proxySecret ?? process.env.ATLAS_PROXY_SECRET ?? '');
  const legacy = options.trustProxy ?? process.env.ATLAS_FORMS_TRUST_PROXY === '1';
  if (legacy) logger.warn('[atlas-formularios] ATLAS_FORMS_TRUST_PROXY=1 (legado): confiando em qualquer proxy de rede privada. Prefira ATLAS_FORMS_TRUSTED_PROXIES e ATLAS_PROXY_SECRET.');
  const nothing = !proxySecret && !list.size && !legacy;
  if (nothing) logger.warn('[atlas-formularios] ATENCAO: ATLAS_PROXY_SECRET e ATLAS_FORMS_TRUSTED_PROXIES vazios. O IP do cliente para limite vira do X-Forwarded-For anexado pelo proxy de rede privada (Caddy) - aproximado.');
  return {
    isTrusted: (address) => list.has(address) || (legacy && isPrivateAddress(address)),
    proxySecret,
    fallbackPrivate: nothing,
  };
}

function sameSecret(received, expected) {
  if (!expected || !received) return false;
  const a = crypto.createHash('sha256').update(String(received)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function rightmostUntrusted(chainHeader, isTrusted) {
  const chain = String(chainHeader || '').split(',').map(normalizeAddress).filter(Boolean);
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    if (!net.isIP(chain[index])) return '';
    if (!isTrusted(chain[index])) return chain[index];
  }
  return '';
}

// 1. X-Atlas-Client-IP com segredo do Worker; 2. par confiavel:
// CF-Connecting-IP e X-Forwarded-For (da direita); 3. sem configuracao, par de
// rede privada: ultimo X-Forwarded-For; 4. socket. CF-Connecting-IP de outro
// par e ignorado.
function clientAddress(req, settings) {
  const options = settings instanceof Set ? { isTrusted: (address) => settings.has(address) } : (settings || {});
  const isTrusted = options.isTrusted || (() => false);
  const peer = normalizeAddress(req.socket?.remoteAddress);
  if (options.proxySecret && sameSecret(req.headers['x-atlas-proxy-secret'], options.proxySecret)) {
    const forwarded = normalizeAddress(req.headers['x-atlas-client-ip']);
    if (net.isIP(forwarded)) return forwarded;
  }
  if (peer && isTrusted(peer)) {
    const cloudflare = normalizeAddress(req.headers['cf-connecting-ip']);
    if (net.isIP(cloudflare)) return cloudflare;
    const forwarded = rightmostUntrusted(req.headers['x-forwarded-for'], isTrusted);
    if (forwarded) return forwarded;
  } else if (options.fallbackPrivate && peer && isPrivateAddress(peer)) {
    const forwarded = rightmostUntrusted(req.headers['x-forwarded-for'], () => false);
    if (forwarded) return forwarded;
  }
  return peer || 'desconhecido';
}

function createFormsServer(options = {}) {
  const databaseUrl = String(options.databaseUrl || process.env.ATLAS_FORMS_DATABASE_URL || '');
  const publicOrigin = String(options.publicOrigin || process.env.ATLAS_FORMS_PUBLIC_ORIGIN || '').replace(/\/+$/, '');
  const filesRoot = path.resolve(options.filesRoot || process.env.ATLAS_FORMS_FILES_ROOT || '/dados/atlas');
  const imageRoot = path.join(filesRoot, 'atlas-form-images');
  const trustedProxies = addressSettings(options, options.logger || console);
  const maxCounters = Number(options.maxCounters) > 0 ? Number(options.maxCounters) : 10000;
  const operationalRoot = path.resolve(options.operationalRoot || process.env.ATLAS_FORMS_OPERATIONAL_FILES_ROOT || '/dados/arquivos');
  const root = options.root || path.resolve(__dirname, '..');
  const counters = new Map();
  let active = 0;
  const assets = {
    'form.css': ['public-forms/form.css', 'text/css; charset=utf-8'],
    'form.js': ['public-forms/form.js', 'application/javascript; charset=utf-8'],
    'form-core.js': ['public-forms/form-core.js', 'application/javascript; charset=utf-8'],
    'brand.svg': ['assets/brand/atnx-logo-horizontal.svg', 'image/svg+xml'],
  };
  const Pool = options.rpc || options.pool ? null : require('pg').Pool;
  const pool = options.pool || (!options.rpc && new Pool({ connectionString: databaseUrl, max: 8, statement_timeout: 30000, application_name: 'atlas-formularios' }));
  const rpc = options.rpc || (async (name, parameters) => {
    if (!/^atlas_v2_[a-z0-9_]+$/.test(name)) throw new Error('Operacao invalida.');
    const entries = Object.entries(parameters || {});
    const args = entries.map(([entry], index) => `${entry} => $${index + 1}`).join(', ');
    try {
      const values = entries.map(([key, value]) =>
        key === 'p_uploads' || key === 'p_answers' ? JSON.stringify(value) : value);
      const response = await pool.query(`select * from public.${name}(${args})`, values);
      return response.fields.length === 1 && response.fields[0].name === name
        ? response.rows[0]?.[name] ?? null
        : response.rows;
    } catch (failure) {
      const publicMessage = String(failure.message || '').match(/^FORM:(.+)$/s)?.[1];
      const error = new Error(publicMessage || 'Nao foi possivel concluir. Tente novamente mais tarde.');
      error.status = failure.code === 'P0002' ? 404 : failure.code === 'P0003' ? 429 : publicMessage ? 400 : 503;
      throw error;
    }
  });
  function imageLocation(storagePath) {
    const clean = String(storagePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.split('/').some((entry) => !entry || entry === '.' || entry === '..')) throw new Error('Caminho de imagem invalido.');
    const location = path.resolve(imageRoot, ...clean.split('/'));
    if (!location.startsWith(`${path.resolve(imageRoot)}${path.sep}`)) throw new Error('Caminho de imagem invalido.');
    return location;
  }
  const storage = options.storage || {
    async upload(storagePath, bytes, mimeType) {
      const location = imageLocation(storagePath);
      await fs.mkdir(path.dirname(location), { recursive: true });
      await fs.writeFile(location, bytes, { flag: 'wx' });
    },
    async download(storagePath) {
      try { return await fs.readFile(imageLocation(storagePath)); }
      catch (failure) { const error = new Error('Imagem nao encontrada.'); error.status = failure.code === 'ENOENT' ? 404 : 503; throw error; }
    },
    async remove(paths) {
      for (const storagePath of paths) await fs.rm(imageLocation(storagePath), { force: true });
    },
  };
  const operationalStorage = options.operationalStorage || {
    async download(fileId) {
      if (!/^[A-Za-z0-9_-]{6,128}$/.test(fileId)) { const error = new Error('Imagem nao encontrada.'); error.status = 404; throw error; }
      const file = path.join(operationalRoot, 'blobs', fileId.slice(0, 2), fileId);
      try {
        const details = await fs.stat(file);
        if (!details.isFile() || details.size > 20 * 1024 * 1024) { const error = new Error('Previa indisponivel.'); error.status = 413; throw error; }
        return await fs.readFile(file);
      } catch (failure) {
        if (failure.status) throw failure;
        const error = new Error('Imagem nao encontrada.'); error.status = failure.code === 'ENOENT' ? 404 : 503; throw error;
      }
    },
  };
  if (!options.rpc && (!databaseUrl || !publicOrigin)) throw new Error('Configure o PostgreSQL e a origem publica somente no servidor.');

  function headers(res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-src https://maps.google.com https://www.google.com; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'");
  }
  function json(res, status, result) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(result));
  }
  function rate(req, action, max, milliseconds) {
    const now = Date.now();
    const address = clientAddress(req, trustedProxies);
    const hash = crypto.createHash('sha256').update(String(address)).digest('hex');
    const bucket = `${hash}:${action}`;
    let record = counters.get(bucket);
    if (!record || record.end <= now) {
      counters.delete(bucket);
      // Mapa cheio: remove janelas vencidas e, se preciso, as mais antigas,
      // em vez de recusar todo IP novo.
      if (counters.size >= maxCounters) {
        for (const [id, entry] of counters) if (entry.end <= now) counters.delete(id);
        while (counters.size >= maxCounters) counters.delete(counters.keys().next().value);
      }
      record = { count: 0, end: now + milliseconds };
      counters.set(bucket, record);
    }
    record.count += 1;
    return record.count <= max;
  }
  async function requestBytes(req, limit) {
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > limit) { const error = new Error('A resposta ultrapassa o tamanho permitido.'); error.status = 413; throw error; }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  function parsePayload(value) {
    let data;
    try { data = JSON.parse(String(value || '')); }
    catch (_) { const error = new Error('Resposta invalida.'); error.status = 400; throw error; }
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.website
      || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(data.requestId || '')) {
      const error = new Error('Resposta invalida.'); error.status = 400; throw error;
    }
    return data;
  }
  async function submission(req) {
    const type = String(req.headers['content-type'] || '');
    const length = Number(req.headers['content-length'] || 0);
    if (/^application\/json(?:;|$)/i.test(type)) {
      if (length > 65536) { const error = new Error('A resposta ultrapassa o tamanho permitido.'); error.status = 413; throw error; }
      return { data: parsePayload((await requestBytes(req, 65536)).toString('utf8')), images: [] };
    }
    if (!/^multipart\/form-data;\s*boundary=/i.test(type)) { const error = new Error('Resposta invalida.'); error.status = 415; throw error; }
    if (length > MAX_REQUEST_BYTES) { const error = new Error('As imagens ultrapassam o limite total de 24 MB.'); error.status = 413; throw error; }
    const raw = await requestBytes(req, MAX_REQUEST_BYTES);
    const form = await new Request('http://localhost', { method: 'POST', headers: { 'Content-Type': type }, body: raw }).formData();
    const data = parsePayload(form.get('payload'));
    const images = [];
    for (const [name, value] of form.entries()) {
      if (!name.startsWith('image:')) continue;
      const columnId = name.slice(6);
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(columnId)
        || !value || typeof value.arrayBuffer !== 'function') { const error = new Error('Uma imagem enviada e invalida.'); error.status = 400; throw error; }
      if (value.size < 1 || value.size > MAX_IMAGE_BYTES) { const error = new Error('Cada imagem deve ter no maximo 6 MB.'); error.status = 413; throw error; }
      const bytes = Buffer.from(await value.arrayBuffer());
      const mimeType = imageType(bytes);
      if (!IMAGE_TYPES[mimeType]) { const error = new Error('Use imagens JPG, PNG, WebP ou GIF.'); error.status = 400; throw error; }
      const original = String(value.name || 'imagem').replace(/[\\/\u0000-\u001f]+/g, '_').slice(0, 180);
      images.push({ columnId: columnId.toLowerCase(), bytes, mimeType, name: original || `imagem.${IMAGE_TYPES[mimeType]}` });
    }
    if (images.length > MAX_IMAGES) { const error = new Error('Envie no maximo 12 imagens por resposta.'); error.status = 413; throw error; }
    return { data, images };
  }
  async function removeUploaded(entries) {
    try { await storage.remove(entries.map((entry) => entry.storagePath)); } catch (_) {}
  }
  async function cleanupImages() {
    try {
      const entries = await rpc('atlas_v2_form_image_cleanup_candidates', { p_limit: 100 });
      const removed = [];
      for (const entry of Array.isArray(entries) ? entries : []) {
        try { await storage.remove([entry.storagePath]); removed.push(entry.id); } catch (_) {}
      }
      if (removed.length) await rpc('atlas_v2_finalize_form_image_cleanup', { p_ids: removed });
    } catch (_) {}
  }

  const server = http.createServer(async (req, res) => {
    headers(res);
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/formularios/saude') return json(res, 200, { success: true, service: 'atlas-formularios', version: '2.6.0', images: true });
      const imageToken = url.pathname.match(/^\/formularios\/imagens\/([a-f0-9]{64})$/)?.[1];
      if (req.method === 'GET' && imageToken) {
        if (!rate(req, 'image', 240, 60000)) return json(res, 429, { error: 'Muitas tentativas. Aguarde um minuto.' });
        const metadata = await rpc('atlas_v2_public_form_image_metadata', { p_token: imageToken });
        if (!metadata?.storagePath) return json(res, 404, { error: 'Imagem nao encontrada.' });
        const bytes = await storage.download(metadata.storagePath);
        res.setHeader('Content-Type', metadata.mimeType || 'application/octet-stream');
        res.setHeader('Content-Length', bytes.length);
        res.setHeader('Content-Disposition', `inline; filename="${String(metadata.name || 'imagem').replace(/["\\\r\n]/g, '_')}"`);
        res.writeHead(200); return res.end(bytes);
      }
      const asset = url.pathname.match(/^\/formularios\/assets\/([^/]+)$/)?.[1];
      if (req.method === 'GET' && assets[asset]) {
        const [relative, mime] = assets[asset];
        const bytes = await fs.readFile(path.join(root, relative));
        res.writeHead(200, { 'Content-Type': mime }); return res.end(bytes);
      }
      const pageToken = url.pathname.match(/^\/formularios\/([a-f0-9]{64})\/?$/)?.[1];
      if (req.method === 'GET' && pageToken) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(await fs.readFile(path.join(root, 'public-forms/index.html')));
      }
      const recordImage = url.pathname.match(/^\/formularios\/api\/([a-f0-9]{64})\/registros\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\/imagens\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/);
      if (recordImage) {
        if (req.method !== 'GET') return json(res, 404, { error: 'Endereco nao encontrado.' });
        if (!rate(req, 'record-image', 120, 60000)) return json(res, 429, { error: 'Muitas tentativas. Aguarde um minuto.' });
        if (active >= 12) return json(res, 503, { error: 'O servidor esta ocupado. Tente novamente em instantes.' });
        active += 1;
        try {
          const metadata = await rpc('atlas_v2_public_form_item_image', {
            p_token: recordImage[1], p_item_id: recordImage[2], p_attachment_id: recordImage[3],
          });
          if (!metadata || !['form', 'operational'].includes(metadata.source)) return json(res, 404, { error: 'Imagem nao encontrada.' });
          const bytes = metadata.source === 'form'
            ? await storage.download(metadata.storagePath)
            : await operationalStorage.download(metadata.fileId);
          const mime = imageType(bytes);
          if (!mime) return json(res, 404, { error: 'Imagem nao encontrada.' });
          res.setHeader('Content-Type', mime);
          res.setHeader('Content-Length', bytes.length);
          res.setHeader('Content-Disposition', `inline; filename="${String(metadata.name || 'imagem').replace(/["\\\r\n]/g, '_')}"`);
          res.writeHead(200); return res.end(bytes);
        } finally { active -= 1; }
      }
      const record = url.pathname.match(/^\/formularios\/api\/([a-f0-9]{64})\/registros\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/);
      const token = record?.[1] || url.pathname.match(/^\/formularios\/api\/([a-f0-9]{64})$/)?.[1];
      if (record && req.method !== 'GET') return json(res, 404, { error: 'Endereco nao encontrado.' });
      if (!token || !['GET', 'POST'].includes(req.method)) return json(res, 404, { error: 'Endereco nao encontrado.' });
      if (!rate(req, 'read', 180, 60000)) return json(res, 429, { error: 'Muitas tentativas. Aguarde um minuto.' });
      if (active >= 12) return json(res, 503, { error: 'O servidor esta ocupado. Tente novamente em instantes.' });
      active += 1;
      try {
        if (record) return json(res, 200, await rpc('atlas_v2_public_form_item_values', { p_token: token, p_item_id: record[2] }));
        if (req.method === 'GET') return json(res, 200, await rpc('atlas_v2_public_form_definition', { p_token: token }));
        if (publicOrigin && req.headers.origin && req.headers.origin !== publicOrigin) return json(res, 403, { error: 'Abra o link do formulario para enviar a resposta.' });
        const submissionType = String(req.headers['content-type'] || '');
        const submissionLength = Number(req.headers['content-length'] || 0);
        if (!/^application\/json(?:;|$)/i.test(submissionType) && !/^multipart\/form-data;\s*boundary=/i.test(submissionType)) return json(res, 415, { error: 'Resposta invalida.' });
        if ((/^application\/json/i.test(submissionType) && submissionLength > 65536)
          || (/^multipart\/form-data/i.test(submissionType) && submissionLength > MAX_REQUEST_BYTES)) return json(res, 413, { error: 'A resposta ultrapassa o tamanho permitido.' });
        if (!rate(req, 'submit-minute', 10, 60000) || !rate(req, 'submit-hour', 60, 3600000)) return json(res, 429, { error: 'Muitas respostas. Aguarde antes de tentar novamente.' });
        const { data, images } = await submission(req);
        const definition = images.length ? await rpc('atlas_v2_public_form_definition', { p_token: token }) : null;
        const allowedImages = new Set((definition?.fields || []).filter((field) => field.type === 'image').map((field) => String(field.columnId).toLowerCase()));
        if (images.some((entry) => !allowedImages.has(entry.columnId))) return json(res, 400, { error: 'Uma imagem foi enviada para um campo que nao esta publicado.' });
        const uploaded = [];
        try {
          for (const image of images) {
            const attachmentId = crypto.randomUUID();
            const accessToken = crypto.randomBytes(32).toString('hex');
            const storagePath = `public-forms/${data.requestId}/${attachmentId}.${IMAGE_TYPES[image.mimeType]}`;
            await storage.upload(storagePath, image.bytes, image.mimeType);
            uploaded.push({ attachmentId, columnId: image.columnId, storagePath, accessToken, name: image.name,
              mimeType: image.mimeType, size: image.bytes.length, viewUrl: `${publicOrigin}/formularios/imagens/${accessToken}` });
          }
          const result = await rpc('atlas_v2_submit_public_form', { p_token: token, p_request_id: data.requestId, p_answers: data.answers, p_uploads: uploaded });
          if (result?.replayed) await removeUploaded(uploaded);
          return json(res, 200, result);
        } catch (error) {
          let recovered = null;
          if (uploaded.length) {
            for (let attempt = 0; attempt < 2 && !recovered; attempt += 1) {
              if (attempt) await new Promise((resolve) => setTimeout(resolve, 300));
              try { recovered = await rpc('atlas_v2_public_form_submission_status', { p_token: token, p_request_id: data.requestId }); } catch (_) {}
            }
          }
          if (recovered?.success) return json(res, 200, recovered);
          await removeUploaded(uploaded);
          throw error;
        }
      } finally { active -= 1; }
    } catch (error) {
      if (res.headersSent || res.destroyed) return;
      json(res, error.status || 503, { error: error.status ? error.message : 'Nao foi possivel concluir. Tente novamente mais tarde.' });
    }
  });
  server.requestTimeout = 100000;
  server.headersTimeout = 15000;
  if (!options.rpc) {
    setTimeout(cleanupImages, 5000).unref();
    setInterval(cleanupImages, 10 * 60 * 1000).unref();
  }
  server.atlasClose = () => pool?.end?.();
  return server;
}
module.exports = { createFormsServer, imageType, clientAddress, addressSettings, MAX_IMAGE_BYTES, MAX_REQUEST_BYTES, MAX_IMAGES };
if (require.main === module) {
  const server = createFormsServer();
  server.listen(Number(process.env.ATLAS_FORMS_PORT || 8788), '0.0.0.0', () => console.log('atlas-formularios 2.6.0 pronto'));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.close(() => Promise.resolve(server.atlasClose?.()).finally(() => process.exit(0))); setTimeout(() => process.exit(1), 10000).unref(); });
}
