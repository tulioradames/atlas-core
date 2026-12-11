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

const crypto = require('node:crypto');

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

// Cabecalhos que o Worker do Cloudflare grava no pedido repassado ao backend.
// O Worker sempre apaga o que vier do navegador com esses nomes.
const CLIENT_IP_HEADER = 'x-atlas-client-ip';
const PROXY_SECRET_HEADER = 'x-atlas-proxy-secret';

/**
 * Origem da requisicao para fins de limite, em ordem:
 * 1. X-Atlas-Client-IP, so quando X-Atlas-Proxy-Secret confere com
 *    ATLAS_PROXY_SECRET (o Worker copia ali o CF-Connecting-IP que ELE
 *    recebeu). Sem o segredo o cabecalho e ignorado.
 * 2. Par TCP em ATLAS_TRUSTED_PROXIES: CF-Connecting-IP e, na falta dele, o
 *    X-Forwarded-For lido da direita, pulando os proxies confiaveis.
 * 3. Nada configurado (fallbackPrivate): par TCP de rede privada (o Caddy no
 *    docker) -> ultimo endereco do X-Forwarded-For, que o proprio Caddy anexa.
 *    Paliativo: so evita juntar todo mundo num balde so.
 * 4. Endereco do socket.
 * CF-Connecting-IP vindo de qualquer outro par e ignorado: e so um cabecalho.
 */
function clientAddress(req, options = new Set()) {
  const settings = options instanceof Set ? { trustedProxies: options } : (options || {});
  const trustedProxies = settings.trustedProxies || new Set();
  const headers = req?.headers || {};
  const peer = normalizeAddress(req?.socket?.remoteAddress);
  if (settings.proxySecret && sameSecret(headers[PROXY_SECRET_HEADER], settings.proxySecret)) {
    const forwarded = normalizeAddress(headers[CLIENT_IP_HEADER]);
    if (net.isIP(forwarded)) return forwarded;
  }
  if (peer && trustedProxies.has(peer)) {
    const cloudflare = normalizeAddress(headers['cf-connecting-ip']);
    if (net.isIP(cloudflare)) return cloudflare;
    const forwarded = rightmostUntrusted(headers['x-forwarded-for'], (entry) => trustedProxies.has(entry));
    if (forwarded) return forwarded;
  } else if (settings.fallbackPrivate && peer && isPrivateAddress(peer)) {
    const forwarded = rightmostUntrusted(headers['x-forwarded-for'], () => false);
    if (forwarded) return forwarded;
  }
  return peer || 'desconhecido';
}

// Modo de leitura do IP do cliente a partir da configuracao. Sem segredo e sem
// proxies confiaveis, avisa alto: o limite por IP fica so aproximado.
function clientAddressOptions({ trustedProxies, proxySecret, fallbackPrivate } = {}, logger = console, service = 'atlas-api') {
  const proxies = trustedProxies instanceof Set ? trustedProxies : parseTrustedProxies(trustedProxies);
  const secret = String(proxySecret || '');
  const nothingConfigured = !secret && proxies.size === 0;
  if (nothingConfigured) {
    logger.warn(`[${service}] ATENCAO: ATLAS_PROXY_SECRET e ATLAS_TRUSTED_PROXIES vazios. O IP do cliente para limite de tentativas vira do X-Forwarded-For anexado pelo proxy de rede privada (Caddy) - aproximado e, atras do Worker, possivelmente o mesmo para todos. Configure ATLAS_PROXY_SECRET no Worker e no servidor.`);
  }
  return { trustedProxies: proxies, proxySecret: secret, fallbackPrivate: fallbackPrivate ?? nothingConfigured };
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

module.exports = {
  createRateLimiter, clientAddress, clientAddressOptions, parseTrustedProxies, normalizeAddress, isPrivateAddress,
  CLIENT_IP_HEADER, PROXY_SECRET_HEADER,
};
