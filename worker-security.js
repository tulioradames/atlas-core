const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(self)',
});

// IP real do navegador para os limites de tentativa da API. Atras do Worker,
// o backend ve o mesmo endereco para todo mundo; com ATLAS_PROXY_SECRET (segredo
// do Worker, igual ao do servidor) o Worker repassa o CF-Connecting-IP que ELE
// recebeu. O que vier do navegador com esses nomes e sempre descartado.
function backendRequest(target, request, env) {
  const upstream = new Request(target, request);
  upstream.headers.delete('X-Atlas-Client-IP');
  upstream.headers.delete('X-Atlas-Proxy-Secret');
  const secret = String(env?.ATLAS_PROXY_SECRET || '');
  const clientIp = request.headers.get('CF-Connecting-IP') || '';
  if (secret && clientIp) {
    upstream.headers.set('X-Atlas-Client-IP', clientIp);
    upstream.headers.set('X-Atlas-Proxy-Secret', secret);
  }
  return upstream;
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const backend = url.hostname.startsWith('SEU-WORKER-HOMOLOG.')
        ? 'https://homolog.seu-backend.exemplo.com.br'
        : 'https://seu-backend.exemplo.com.br';
      const backendSocket = backend.replace(/^https:/, 'wss:');
      const response = url.pathname.startsWith('/atlas-api/')
        ? await fetch(backendRequest(`${backend}${url.pathname}${url.search}`, request, env))
        : await env.ASSETS.fetch(request);
      const headers = new Headers(response.headers);
      Object.entries(SECURITY_HEADERS).forEach(([name, value]) => headers.set(name, value));

      // Respostas da API (inclusive arquivos enviados por usuarios) mantem a CSP
      // restritiva da propria API; a CSP do aplicativo permitiria executar
      // scripts de 'self' dentro de um arquivo aberto no navegador.
      if (url.pathname.startsWith('/atlas-api/')) {
        if (!headers.has('Content-Security-Policy')) {
          headers.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; sandbox");
        }
      } else headers.set('Content-Security-Policy', `default-src 'self'; script-src 'self' 'sha256-23T6ebWq3YVWQWi1zv+lunKWwVmWQJSKWqmtbtoIlZo='; style-src 'self' 'unsafe-inline'; img-src https://tile.openstreetmap.org 'self' data: blob: ${backend} https://drive.google.com https://*.googleusercontent.com https://*.usercontent.google.com; connect-src 'self' ${backend} ${backendSocket} https://script.google.com https://script.googleusercontent.com; frame-src https://maps.google.com https://www.google.com https://drive.google.com https://docs.google.com https://script.google.com https://*.googleusercontent.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; worker-src 'self' blob:`);
      if (url.hostname.startsWith('SEU-WORKER-HOMOLOG.')) headers.set('X-Robots-Tag', 'noindex, noarchive');
      if (url.pathname.startsWith('/atlas-api/')) {
        headers.set('Cache-Control', 'no-store');
      } else if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/service-worker.js') {
        headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      }

      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch (error) {
      console.error(JSON.stringify({ event: 'asset_fetch_failed', message: String(error?.message || error) }));
      return Response.json({ error: 'Nao foi possivel carregar o Atlas.' }, { status: 500 });
    }
  },
};
