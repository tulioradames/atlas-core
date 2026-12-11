'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomToken, sha256, readJson, sendJson } = require('./security.cjs');
const { createRateLimiter } = require('./rate-limit.cjs');

const BUCKETS = new Set(['atlas-chat', 'atlas-avatares', 'atlas-direct']);
const MAX_UPLOAD = 30 * 1024 * 1024;
// Tipos que o navegador pode abrir direto (inline). Qualquer outro tipo e
// entregue como anexo (download), sem permitir que o navegador o interprete.
const INLINE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'application/pdf', 'text/plain']);
// Tipos ativos que nunca sao aceitos, nem como anexo.
const BLOCKED_MIME = new Set([
  'text/html', 'application/xhtml+xml', 'image/svg+xml', 'application/javascript', 'text/javascript',
  'application/ecmascript', 'text/ecmascript', 'application/x-javascript', 'text/xml', 'application/xml',
  'text/xsl', 'application/xslt+xml', 'application/x-shockwave-flash', 'multipart/x-mixed-replace',
]);
const AVATAR_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const AVATAR_NAME = /^[A-Za-z0-9_-]{1,64}\.(?:jpe?g|png|webp)$/;
// Cota simples por pessoa, por hora.
const USER_UPLOADS_PER_HOUR = 120;
const USER_BYTES_PER_HOUR = 512 * 1024 * 1024;

function storageError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function cleanMime(value) {
  const mime = String(value || '').split(';')[0].trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/.test(mime) ? mime : 'application/octet-stream';
}

function imageMime(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return '';
}

// Cabecalhos de entrega: so tipos da lista INLINE abrem no navegador; o resto
// vai como anexo. Tipos ativos viram application/octet-stream.
function deliveryHeaders(mimeType, objectPath) {
  const mime = cleanMime(mimeType);
  const name = String(objectPath || 'arquivo').split('/').pop().replace(/[^\x20-\x7e]|["\\;]/g, '_') || 'arquivo';
  const inline = INLINE_MIME.has(mime);
  return {
    'Content-Type': inline || !BLOCKED_MIME.has(mime) ? mime : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"`,
    'X-Content-Type-Options': 'nosniff',
    // O visualizador de PDF do navegador nao funciona com sandbox.
    'Content-Security-Policy': mime === 'application/pdf'
      ? "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
      : "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; sandbox",
  };
}

function cleanPath(value) {
  let decoded;
  try { decoded = decodeURIComponent(String(value || '')); } catch (_) { throw storageError('Caminho de arquivo invalido.'); }
  const clean = decoded.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = clean.split('/');
  if (!clean || clean.length > 700 || parts.some((part) => !part || part === '.' || part === '..' || /[\u0000-\u001f]/.test(part))) {
    throw storageError('Caminho de arquivo invalido.');
  }
  return clean;
}

function cleanBucket(value) {
  const bucket = String(value || '');
  if (!BUCKETS.has(bucket)) throw storageError('Area de arquivos invalida.', 403);
  return bucket;
}

function fileLocation(root, bucket, objectPath) {
  const bucketRoot = path.resolve(root, bucket);
  const location = path.resolve(bucketRoot, ...objectPath.split('/'));
  if (location !== bucketRoot && !location.startsWith(`${bucketRoot}${path.sep}`)) throw storageError('Caminho de arquivo invalido.');
  return location;
}

async function requestBytes(req, limit = MAX_UPLOAD) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw storageError('O arquivo ultrapassa o limite permitido.', 413);
    chunks.push(chunk);
  }
  if (!total) throw storageError('O arquivo esta vazio.');
  return Buffer.concat(chunks);
}

function createStorage(database, config, dependencies = {}) {
  const limiter = dependencies.limiter || createRateLimiter({ maxEntries: 10000 });

  async function requireActiveUser(userId) {
    const active = await database.transaction(async (client) => {
      const result = await client.query('select public.atlas_v2_is_active_user() as active');
      return result.rows[0]?.active === true;
    }, userId);
    if (!active) throw storageError('Seu acesso precisa estar liberado para enviar arquivos.', 403);
  }

  // Mantem no maximo a foto nova e a que o perfil ainda aponta; as demais
  // fotos da pessoa sao apagadas, para que envios repetidos nao acumulem disco.
  async function pruneAvatars(userId, keepPath) {
    const current = await database.transaction(async (client) => {
      const result = await client.query('select foto_path from public.atlas_profiles where id = $1', [userId]);
      return String(result.rows[0]?.foto_path || '');
    }, userId);
    const stale = await database.pool.query(
      `select object_path from public.atlas_files
        where bucket = 'atlas-avatares' and owner_id = $1 and deleted_at is null and object_path <> all($2::text[])`,
      [userId, [keepPath, current]],
    );
    for (const row of stale.rows) {
      if (!String(row.object_path).startsWith(`${userId}/`)) continue;
      await fs.rm(fileLocation(config.filesRoot, 'atlas-avatares', row.object_path), { force: true });
      await database.pool.query(
        `update public.atlas_files set deleted_at = now(), updated_at = now()
          where bucket = 'atlas-avatares' and object_path = $1`,
        [row.object_path],
      );
    }
  }

  async function canUseObject(userId, bucket, objectPath, capability) {
    const parts = objectPath.split('/');
    if (bucket === 'atlas-direct') {
      if (!/^[a-f0-9-]{36}$/i.test(parts[0]) || parts.length !== 3) return false;
      if (capability !== 'view' && parts[1] !== String(userId)) return false;
      return database.transaction(async client => {
        const result = await client.query('select id from public.atlas_direct_conversations where id=$1 and public.atlas_v2_is_active_user()', [parts[0]]);
        return result.rowCount === 1;
      }, userId);
    }
    if (bucket === 'atlas-avatares') {
      if (parts[0] !== String(userId)) return false;
      return capability !== 'upload' || (parts.length === 2 && AVATAR_NAME.test(parts[1]));
    }
    if (bucket === 'atlas-chat') {
      const itemId = parts[0];
      if (!/^[a-f0-9-]{36}$/i.test(itemId)) return false;
      // Envio (e sobrescrita) so no proprio diretorio: item/<usuario>/arquivo.
      if (capability === 'upload' && (parts.length !== 3 || parts[1] !== String(userId))) return false;
      if (capability === 'delete' && parts[1] !== String(userId)) {
        return database.transaction(async (client) => {
          const result = await client.query('select public.atlas_v2_is_admin() as allowed');
          return result.rows[0]?.allowed === true;
        }, userId);
      }
      return database.transaction(async (client) => {
        const functionName = capability === 'upload' ? 'atlas_v2_can_edit_board' : 'atlas_v2_can_view_board';
        const result = await client.query(
          `select public.${functionName}(i.board_id) as allowed from public.atlas_v2_items i where i.id = $1 limit 1`,
          [itemId],
        );
        return result.rows[0]?.allowed === true;
      }, userId);
    }
    return false;
  }

  async function upload(req, res, session) {
    const bucket = cleanBucket(req.headers['x-atlas-bucket']);
    const objectPath = cleanPath(req.headers['x-atlas-path']);
    const mimeType = cleanMime(req.headers['x-atlas-content-type'] || req.headers['content-type'] || 'application/octet-stream');
    const upsert = String(req.headers['x-atlas-upsert'] || '') === '1';
    const userId = String(session.user.id);
    if (BLOCKED_MIME.has(mimeType)) throw storageError('Este tipo de arquivo não é permitido.', 415);
    if (bucket === 'atlas-avatares' && !AVATAR_MIME.has(mimeType)) throw storageError('A foto deve ser JPEG, PNG ou WebP.', 415);
    await requireActiveUser(userId);
    if (!await canUseObject(userId, bucket, objectPath, 'upload')) throw storageError('Sem permissão para enviar este arquivo.', 403);
    if (!limiter.hit(`envios:${userId}`, USER_UPLOADS_PER_HOUR, 60 * 60 * 1000)) {
      throw storageError('Muitos envios em pouco tempo. Aguarde alguns minutos.', 429);
    }
    const bytes = await requestBytes(req, bucket === 'atlas-direct' ? 10 * 1024 * 1024 : MAX_UPLOAD);
    if (!limiter.hit(`bytes:${userId}`, USER_BYTES_PER_HOUR, 60 * 60 * 1000, bytes.length)) {
      throw storageError('Limite de envio por hora atingido. Tente novamente mais tarde.', 429);
    }
    if (bucket === 'atlas-avatares' && imageMime(bytes) !== (mimeType === 'image/jpg' ? 'image/jpeg' : mimeType)) {
      throw storageError('A foto deve ser JPEG, PNG ou WebP.', 415);
    }
    const location = fileLocation(config.filesRoot, bucket, objectPath);
    await fs.mkdir(path.dirname(location), { recursive: true });
    const temp = `${location}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temp, bytes, { flag: 'wx' });
    try {
      if (!upsert) {
        try { await fs.access(location); throw storageError('Ja existe um arquivo com este nome.', 409); }
        catch (error) { if (error.status) throw error; if (error.code !== 'ENOENT') throw error; }
      }
      await fs.rename(temp, location);
      await database.pool.query(
        `insert into public.atlas_files (bucket, object_path, owner_id, mime_type, size_bytes, sha256, updated_at, deleted_at)
         values ($1, $2, $3, $4, $5, $6, now(), null)
         on conflict (bucket, object_path) do update set owner_id = excluded.owner_id, mime_type = excluded.mime_type,
           size_bytes = excluded.size_bytes, sha256 = excluded.sha256, updated_at = now(), deleted_at = null`,
        [bucket, objectPath, session.user.id, mimeType, bytes.length, sha256(bytes)],
      );
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
    }
    if (bucket === 'atlas-avatares') {
      await pruneAvatars(userId, objectPath).catch((error) => console.error('[atlas-api] limpeza de fotos', error?.message || error));
    }
    sendJson(res, 200, { data: { path: objectPath, fullPath: `${bucket}/${objectPath}` }, error: null });
  }

  async function remove(req, res, session) {
    const body = await readJson(req, 256 * 1024);
    const bucket = cleanBucket(body.bucket);
    const paths = Array.isArray(body.paths) ? body.paths.map(cleanPath) : [];
    if (!paths.length || paths.length > 100) throw storageError('Lista de arquivos invalida.');
    for (const objectPath of paths) {
      if (!await canUseObject(session.user.id, bucket, objectPath, 'delete')) throw storageError('Sem permissao para remover este arquivo.', 403);
    }
    for (const objectPath of paths) {
      await fs.rm(fileLocation(config.filesRoot, bucket, objectPath), { force: true });
      await database.pool.query(
        'update public.atlas_files set deleted_at = now(), updated_at = now() where bucket = $1 and object_path = $2',
        [bucket, objectPath],
      );
    }
    sendJson(res, 200, { data: paths.map((objectPath) => ({ name: objectPath })), error: null });
  }

  async function sign(req, res, session) {
    const body = await readJson(req, 64 * 1024);
    const bucket = cleanBucket(body.bucket);
    const objectPath = cleanPath(body.path);
    if (bucket === 'atlas-direct') throw storageError('Abra o anexo pela conversa autenticada.', 403);
    const expiresIn = Math.max(60, Math.min(3600, Number(body.expiresIn || 300)));
    if (!await canUseObject(session.user.id, bucket, objectPath, 'view')) throw storageError('Sem permissao para abrir este arquivo.', 403);
    const exists = await database.pool.query(
      'select mime_type from public.atlas_files where bucket = $1 and object_path = $2 and deleted_at is null limit 1',
      [bucket, objectPath],
    );
    if (!exists.rowCount) throw storageError('Arquivo nao encontrado.', 404);
    const token = randomToken(32);
    await database.pool.query(
      `insert into public.atlas_file_links (token_hash, bucket, object_path, created_by, expires_at)
       values ($1, $2, $3, $4, now() + ($5::text || ' seconds')::interval)`,
      [sha256(token), bucket, objectPath, session.user.id, expiresIn],
    );
    sendJson(res, 200, { data: { signedUrl: `/atlas-api/v1/storage/file/${token}` }, error: null });
  }

  async function download(req, res, token) {
    const result = await database.pool.query(
      `select l.bucket, l.object_path, f.mime_type, f.size_bytes
         from public.atlas_file_links l join public.atlas_files f using (bucket, object_path)
        where l.token_hash = $1 and l.expires_at > now() and f.deleted_at is null limit 1`,
      [sha256(token)],
    );
    const file = result.rows[0];
    if (!file) throw storageError('Link vencido ou arquivo nao encontrado.', 404);
    const bytes = await fs.readFile(fileLocation(config.filesRoot, file.bucket, file.object_path)).catch((error) => {
      if (error.code === 'ENOENT') throw storageError('Arquivo nao encontrado.', 404);
      throw error;
    });
    res.writeHead(200, {
      ...deliveryHeaders(file.mime_type, file.object_path),
      'Content-Length': bytes.length,
      'Cache-Control': 'private, max-age=60',
    });
    res.end(bytes);
  }

  return { upload, remove, sign, download, cleanPath, cleanBucket, canUseObject };
}

module.exports = {
  createStorage, cleanPath, cleanBucket, cleanMime, deliveryHeaders, fileLocation, BUCKETS, MAX_UPLOAD, INLINE_MIME, BLOCKED_MIME,
};
