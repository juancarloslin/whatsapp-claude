// Servicio principal: WhatsApp + servidor HTTP (MCP, vinculación y estado).
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import QRCode from 'qrcode';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { config } from './config.js';
import { Store } from './store.js';
import { WhatsApp } from './wa.js';
import { buildMcpServer } from './mcp.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const store = new Store(config.dbPath);
const wa = new WhatsApp(config, store);
const log = wa.log;

function authorized(req, url) {
  const h = req.headers.authorization || '';
  const given = h.startsWith('Bearer ') ? h.slice(7).trim() : (url.searchParams.get('token') || '');
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(config.token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const json = (res, code, data) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
};

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 4 * 1024 * 1024) throw new Error('cuerpo demasiado grande');
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : undefined;
}

const linkPage = (token) => `<!doctype html><html lang="es"><head><meta charset="utf-8">
<title>Vincular WhatsApp con Claude</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font-family:system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 16px;color:#1f2328}
#qr img{width:320px;height:320px;image-rendering:pixelated}.ok{color:#1a7f37;font-weight:600}ol{line-height:1.6}</style></head>
<body><h1>Vincular WhatsApp</h1><div id="st">Cargando…</div><div id="qr"></div>
<ol><li>En el teléfono abra WhatsApp → <b>Ajustes → Dispositivos vinculados</b>.</li>
<li>Toque <b>Vincular un dispositivo</b> y escanee el código.</li></ol>
<script>const t=${JSON.stringify(token)};
async function tick(){try{const r=await fetch('/api/qr?format=svg&token='+encodeURIComponent(t));const d=await r.json();
const st=document.getElementById('st'),q=document.getElementById('qr');
if(d.state==='open'){st.innerHTML='<p class="ok">✔ Vinculado como '+(d.me&&d.me.id||'')+'</p>';q.innerHTML='';return}
st.textContent='Estado: '+d.state;q.innerHTML=d.svg?'<img src="data:image/svg+xml;base64,'+btoa(d.svg)+'">':''}catch(e){}
setTimeout(tick,3000)}tick();</script></body></html>`;

const httpServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname === '/health') {
      return json(res, 200, { ok: true, state: wa.state, version: pkg.version });
    }
    if (!authorized(req, url)) {
      res.setHeader('www-authenticate', 'Bearer');
      return json(res, 401, { error: 'no autorizado: falta el token (Authorization: Bearer ...)' });
    }

    if (url.pathname === '/mcp') {
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' });
        return res.end();
      }
      const body = await readBody(req);
      const server = buildMcpServer({ wa, store, config, version: pkg.version });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { transport.close(); server.close(); });
      await server.connect(transport);
      return transport.handleRequest(req, res, body);
    }

    if (url.pathname === '/api/status') return json(res, 200, wa.status());

    if (url.pathname === '/api/qr') {
      const out = { state: wa.state, me: wa.me, qr: wa.qr };
      if (wa.qr && url.searchParams.get('format') === 'svg') out.svg = await QRCode.toString(wa.qr, { type: 'svg', margin: 2 });
      return json(res, 200, out);
    }

    if (url.pathname === '/api/pair' && req.method === 'POST') {
      const { phone } = (await readBody(req)) || {};
      if (!phone) return json(res, 400, { error: 'falta "phone"' });
      const code = await wa.requestPairingCode(phone);
      return json(res, 200, { code });
    }

    if (url.pathname === '/api/logout' && req.method === 'POST') {
      await wa.logout();
      return json(res, 200, { ok: true });
    }

    if (url.pathname === '/link') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(linkPage(config.token));
    }

    return json(res, 404, { error: 'no encontrado' });
  } catch (e) {
    log.error({ err: e.message, path: url.pathname }, 'error en la petición');
    if (!res.headersSent) json(res, 500, { error: e.message });
  }
});

httpServer.listen(config.port, config.host, () => {
  log.info(`whatsapp-claude ${pkg.version} escuchando en http://${config.host}:${config.port} (MCP en /mcp)`);
  if (config.tokenFile) log.info(`Token generado en ${config.tokenFile}`);
});

await wa.start();

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    log.info('deteniendo…');
    await wa.stop();
    httpServer.close();
    setTimeout(() => process.exit(0), 500).unref();
  });
}
