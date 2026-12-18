// Configuración leída de variables de entorno (ver packaging/config.env).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const env = process.env;
const bool = (v, d = false) => (v === undefined || v === '' ? d : /^(1|true|yes|si|sí|on)$/i.test(v));
const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);

const stateDir = env.WA_STATE_DIR || path.join(process.cwd(), 'data');

export const config = {
  host: env.WA_HOST || '127.0.0.1',
  port: Number(env.WA_PORT || 3100),
  stateDir,
  authDir: path.join(stateDir, 'auth'),
  dbPath: path.join(stateDir, 'whatsapp.db'),
  token: env.WA_MCP_TOKEN || '',
  readOnly: bool(env.WA_READ_ONLY, false),
  sendAllowlist: list(env.WA_SEND_ALLOWLIST),
  fullHistory: bool(env.WA_FULL_HISTORY, true),
  logLevel: env.WA_LOG_LEVEL || 'info',
  deviceName: env.WA_DEVICE_NAME || 'Claude (whatsapp-claude)',
  maxResults: Number(env.WA_MAX_RESULTS || 200),
};

fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });

// Si no hay token en la configuración, se genera uno persistente en el directorio de estado.
if (!config.token) {
  const tokenFile = path.join(config.stateDir, 'token');
  if (fs.existsSync(tokenFile)) {
    config.token = fs.readFileSync(tokenFile, 'utf8').trim();
  } else {
    config.token = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(tokenFile, config.token + '\n', { mode: 0o600 });
  }
  config.tokenFile = tokenFile;
}
