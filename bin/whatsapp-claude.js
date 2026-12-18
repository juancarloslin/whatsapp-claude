#!/usr/bin/env node
// CLI de administración de whatsapp-claude.
import fs from 'node:fs';
import path from 'node:path';
import qrcodeTerminal from 'qrcode-terminal';

const CONF = process.env.WA_CONFIG || '/etc/whatsapp-claude/config.env';

function loadEnvFile(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
    return true;
  } catch (e) {
    if (e.code === 'EACCES') {
      console.error(`Sin permiso para leer ${file}. Ejecute con sudo.`);
      process.exit(1);
    }
    return false;
  }
}

const [cmd, ...args] = process.argv.slice(2);

if (cmd === 'serve') {
  await import('../src/server.js');
} else {
  loadEnvFile(CONF);
  const host = process.env.WA_HOST && process.env.WA_HOST !== '0.0.0.0' ? process.env.WA_HOST : '127.0.0.1';
  const base = process.env.WA_URL || `http://${host}:${process.env.WA_PORT || 3100}`;
  let token = process.env.WA_MCP_TOKEN || '';
  if (!token) {
    const tf = path.join(process.env.WA_STATE_DIR || '/var/lib/whatsapp-claude', 'token');
    try { token = fs.readFileSync(tf, 'utf8').trim(); } catch { /* sin token */ }
  }

  const api = async (p, opts = {}) => {
    let r;
    try {
      r = await fetch(base + p, { ...opts, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(opts.headers || {}) } });
    } catch {
      console.error(`No se pudo conectar con ${base}. ¿Está corriendo el servicio? (systemctl status whatsapp-claude)`);
      process.exit(1);
    }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { console.error(`Error ${r.status}: ${data.error || ''}`); process.exit(1); }
    return data;
  };

  switch (cmd) {
    case 'status': {
      console.log(JSON.stringify(await api('/api/status'), null, 2));
      break;
    }
    case 'qr': {
      // Muestra el QR en la terminal y lo renueva hasta que se vincule.
      let last = null;
      for (;;) {
        const d = await api('/api/qr');
        if (d.state === 'open') { console.log(`\n✔ Vinculado como ${d.me?.id || ''}`); break; }
        if (d.qr && d.qr !== last) {
          last = d.qr;
          console.clear();
          console.log('WhatsApp → Ajustes → Dispositivos vinculados → Vincular un dispositivo\n');
          qrcodeTerminal.generate(d.qr, { small: true });
          console.log('\n(El código se renueva solo; Ctrl+C para salir)');
        } else if (!d.qr) {
          process.stdout.write(`\rEstado: ${d.state}…   `);
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      break;
    }
    case 'pair': {
      const phone = args[0];
      if (!phone) { console.error('Uso: whatsapp-claude pair <número con código de país, ej. 595981123456>'); process.exit(2); }
      const { code } = await api('/api/pair', { method: 'POST', body: JSON.stringify({ phone }) });
      console.log(`Código de vinculación: ${code}`);
      console.log('En el teléfono: Dispositivos vinculados → Vincular un dispositivo → "Vincular con el número de teléfono" e ingrese el código.');
      break;
    }
    case 'logout': {
      await api('/api/logout', { method: 'POST' });
      console.log('Sesión cerrada y datos locales borrados. Vuelva a vincular con: sudo whatsapp-claude qr');
      break;
    }
    case 'token': {
      if (!token) { console.error('No se encontró el token.'); process.exit(1); }
      console.log(token);
      break;
    }
    case 'claude-config': {
      const mcpUrl = `${base}/mcp`;
      console.log(`# Claude Code (CLI):
claude mcp add --transport http whatsapp ${mcpUrl} --header "Authorization: Bearer ${token}"

# Claude Desktop (claude_desktop_config.json → "mcpServers"):
${JSON.stringify({ whatsapp: { command: 'npx', args: ['-y', 'mcp-remote', mcpUrl, ...(/\/\/(127\.0\.0\.1|localhost)[:/]/.test(mcpUrl) ? [] : ['--allow-http']), '--header', `Authorization: Bearer ${token}`] } }, null, 2)}
`);
      break;
    }
    default:
      console.log(`whatsapp-claude — conecta Claude con su cuenta personal de WhatsApp (MCP)

Uso: whatsapp-claude <comando>

  serve              Inicia el servicio (lo usa systemd)
  status             Estado de la conexión y del almacén local
  qr                 Muestra el código QR en la terminal para vincular
  pair <número>      Vincula usando código de 8 caracteres en lugar de QR
  logout             Desvincula el dispositivo y borra los datos locales
  token              Muestra el token de acceso al MCP
  claude-config      Imprime la configuración para Claude Code / Claude Desktop

Los comandos de administración leen ${CONF}; ejecútelos con sudo.`);
  }
}
