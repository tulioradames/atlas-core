'use strict';

const net = require('node:net');

// Limitador em memoria compartilhado por auth, social, storage e ajuda. Cada chave
// guarda um contador por janela; quando o mapa enche, removemos primeiro as
// janelas vencidas e depois as mais antigas, para que um volume grande de IPs
// novos nunca bloqueie todo mundo.

function normalizeAddress(value) {
  let text = String(value || '').trim();
  if (text.startsWith('[') && text.includes(']')) text = text.slice(1, text.indexOf(']'));
  if (/^::ffff:/i.test(text) && net.isIPv4(text.slice(7))) text = text.slice(7);
  return text.toLowerCase();
}

function parseTrustedProxies(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(',');
  return new Set(list.map(normalizeAddress).filter((entry) => net.isIP(entry)));
}

// Origem da requisicao para fins de limite:
// 1. CF-Connecting-IP, definido pela borda do Cloudflare;
// 2. X-Forwarded-For somente quando o par TCP e um proxy confiavel configurado
//    (lido da direita para a esquerda, ignorando os proxies confiaveis);
// 3. endereco do socket.
// O primeiro valor do X-Forwarded-For e controlado pelo cliente e nunca e usado
// diretamente.
function clientAddress(req, trustedProxies = new Set()) {
  const headers = req?.headers || {};
  const peer = normalizeAddress(req?.socket?.remoteAddress);
  const cloudflare = normalizeAddress(headers['cf-connecting-ip']);
  if (cloudflare && net.isIP(cloudflare)) return cloudflare;
  if (peer && trustedProxies.has(peer)) {
    const chain = String(headers['x-forwarded-for'] || '').split(',').map(normalizeAddress).filter(Boolean);
    for (let index = chain.length - 1; index >= 0; index -= 1) {
      if (!net.isIP(chain[index])) break;
      if (!trustedProxies.has(chain[index])) return chain[index];
    }
  }
  return peer || 'desconhecido';
}

function createRateLimiter(options = {}) {
  const maxEntries = Number(options.maxEntries) > 0 ? Number(options.maxEntries) : 10000;
  const clock = options.now || Date.now;
  const entries = new Map();

  function makeRoom(now) {
    for (const [key, value] of entries) if (value.until <= now) entries.delete(key);
    while (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
  }

  // Soma `amount` ao contador da chave e informa se ainda esta dentro do limite.
  function hit(key, maximum, windowMs, amount = 1) {
    const now = clock();
    let entry = entries.get(key);
    if (!entry || entry.until <= now) {
      entries.delete(key);
      if (entries.size >= maxEntries) makeRoom(now);
      entry = { count: 0, until: now + windowMs };
      entries.set(key, entry);
    }
    entry.count += amount;
    return entry.count <= maximum;
  }

  // Consulta sem contar: `amount` a mais ainda caberia no limite? Serve para
  // quem precisa conferir varios limites antes de gastar qualquer um deles.
  function allows(key, maximum, amount = 1) {
    const entry = entries.get(key);
    const count = entry && entry.until > clock() ? entry.count : 0;
    return count + amount <= maximum;
  }

  return { hit, allows, size: () => entries.size, clear: () => entries.clear() };
}

module.exports = { createRateLimiter, clientAddress, parseTrustedProxies, normalizeAddress };
