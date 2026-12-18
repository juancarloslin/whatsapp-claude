// Conexión a WhatsApp Web (dispositivo vinculado) con Baileys.
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import pino from 'pino';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  getContentType,
  isJidGroup,
  jidNormalizedUser,
  normalizeMessageContent,
  useMultiFileAuthState,
  BufferJSON,
} from 'baileys';

const tsOf = (t) => {
  if (t == null) return 0;
  if (typeof t === 'number') return t;
  if (typeof t === 'object' && typeof t.toNumber === 'function') return t.toNumber();
  return Number(t) || 0;
};

/** Extrae un texto legible y el tipo de un WAMessage. */
export function describeMessage(msg) {
  const content = normalizeMessageContent(msg.message);
  if (!content) return { type: null, text: null, quotedId: null };
  const type = getContentType(content);
  const c = content[type] || {};
  const quotedId = c?.contextInfo?.stanzaId || null;
  let text = null;
  switch (type) {
    case 'conversation': text = content.conversation; break;
    case 'extendedTextMessage': text = c.text; break;
    case 'imageMessage': text = `[imagen]${c.caption ? ' ' + c.caption : ''}`; break;
    case 'videoMessage': text = `[video]${c.caption ? ' ' + c.caption : ''}`; break;
    case 'audioMessage': text = c.ptt ? '[nota de voz]' : '[audio]'; break;
    case 'documentMessage': text = `[documento: ${c.fileName || 'sin nombre'}]${c.caption ? ' ' + c.caption : ''}`; break;
    case 'documentWithCaptionMessage': {
      const d = c.message?.documentMessage || {};
      text = `[documento: ${d.fileName || 'sin nombre'}]${d.caption ? ' ' + d.caption : ''}`; break;
    }
    case 'stickerMessage': text = '[sticker]'; break;
    case 'locationMessage': text = `[ubicación ${c.degreesLatitude},${c.degreesLongitude}]${c.name ? ' ' + c.name : ''}`; break;
    case 'liveLocationMessage': text = '[ubicación en tiempo real]'; break;
    case 'contactMessage': text = `[contacto: ${c.displayName || ''}]`; break;
    case 'contactsArrayMessage': text = `[contactos: ${(c.contacts || []).map((x) => x.displayName).join(', ')}]`; break;
    case 'reactionMessage': text = `[reacción ${c.text || ''} al mensaje ${c.key?.id || ''}]`; break;
    case 'pollCreationMessage':
    case 'pollCreationMessageV2':
    case 'pollCreationMessageV3':
      text = `[encuesta] ${c.name || ''}: ${(c.options || []).map((o) => o.optionName).join(' / ')}`; break;
    case 'buttonsResponseMessage': text = c.selectedDisplayText; break;
    case 'listResponseMessage': text = c.title; break;
    case 'templateButtonReplyMessage': text = c.selectedDisplayText; break;
    case 'protocolMessage':
    case 'senderKeyDistributionMessage':
    case 'messageContextInfo':
      return { type, text: null, quotedId: null, skip: true };
    default: text = `[${type}]`;
  }
  return { type, text, quotedId };
}

export class WhatsApp extends EventEmitter {
  constructor(config, store) {
    super();
    this.config = config;
    this.store = store;
    this.logger = pino({ level: config.logLevel === 'debug' ? 'debug' : 'warn' });
    this.log = pino({ level: config.logLevel });
    this.sock = null;
    this.state = 'starting'; // starting | qr | connecting | open | closed | logged_out
    this.qr = null;
    this.me = null;
    this.retry = 0;
    this.stopped = false;
  }

  status() {
    return {
      state: this.state,
      linked: this.state === 'open',
      waitingForQr: this.state === 'qr',
      me: this.me,
      readOnly: this.config.readOnly,
      ...this.store.stats(),
      historySyncedAt: this.store.getMeta('history_synced_at'),
    };
  }

  async start() {
    this.stopped = false;
    const { state, saveCreds } = await useMultiFileAuthState(this.config.authDir);
    let version;
    try { ({ version } = await fetchLatestBaileysVersion()); } catch { /* usa la versión por defecto */ }

    const sock = makeWASocket({
      auth: state,
      version,
      logger: this.logger,
      browser: Browsers.macOS('Desktop'),
      syncFullHistory: this.config.fullHistory,
      markOnlineOnConnect: false, // así el teléfono sigue recibiendo notificaciones
      emitOwnEvents: true,
      getMessage: async (key) => this.store.getRawMessage(key.id)?.message,
    });
    this.sock = sock;
    this.state = 'connecting';

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (u) => {
      const { connection, lastDisconnect, qr } = u;
      if (qr) {
        this.qr = qr;
        this.state = 'qr';
        this.log.info('Código QR disponible: ejecute "sudo whatsapp-claude qr" o abra /link');
        this.emit('qr', qr);
      }
      if (connection === 'open') {
        this.state = 'open';
        this.qr = null;
        this.retry = 0;
        this.me = sock.user ? { id: jidNormalizedUser(sock.user.id), lid: sock.user.lid || null, name: sock.user.name || null } : null;
        this.log.info({ me: this.me }, 'WhatsApp conectado');
        this.emit('open');
        this.syncGroups().catch((e) => this.log.warn({ err: e.message }, 'no se pudieron leer los grupos'));
      }
      if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        if (this.stopped) return;
        if (code === DisconnectReason.loggedOut) {
          this.log.warn('La sesión fue cerrada desde el teléfono. Se necesita vincular de nuevo.');
          this.state = 'logged_out';
          this.me = null;
          await this.resetAuth();
          setTimeout(() => this.start(), 1000);
          return;
        }
        this.state = 'closed';
        const delay = code === DisconnectReason.restartRequired ? 0 : Math.min(60000, 2000 * 2 ** this.retry++);
        this.log.warn({ code, delay }, 'Conexión cerrada, reintentando');
        setTimeout(() => this.start(), delay);
      }
    });

    sock.ev.on('lid-mapping.update', (m) => {
      for (const x of [].concat(m || [])) this.store.setLid(x.lid, x.pn);
    });

    sock.ev.on('messaging-history.set', ({ chats, contacts, messages, lidPnMappings, isLatest, progress }) => {
      this.store.tx(() => {
        for (const x of lidPnMappings || []) this.store.setLid(x.lid, x.pn);
        for (const c of contacts || []) this.saveContact(c);
        for (const c of chats || []) this.saveChat(c);
        for (const m of messages || []) this.saveMessage(m);
      });
      this.log.info({ chats: chats?.length, contacts: contacts?.length, messages: messages?.length, progress }, 'historial sincronizado');
      if (isLatest || progress === 100) this.store.setMeta('history_synced_at', new Date().toISOString());
    });

    sock.ev.on('chats.upsert', (chats) => this.store.tx(() => chats.forEach((c) => this.saveChat(c))));
    sock.ev.on('chats.update', (chats) => this.store.tx(() => chats.forEach((c) => this.saveChat(c))));
    sock.ev.on('contacts.upsert', (cs) => this.store.tx(() => cs.forEach((c) => this.saveContact(c))));
    sock.ev.on('contacts.update', (cs) => this.store.tx(() => cs.forEach((c) => this.saveContact(c))));
    sock.ev.on('groups.upsert', (gs) => this.store.tx(() => gs.forEach((g) => this.store.upsertChat({ jid: g.id, name: g.subject, isGroup: true }))));
    sock.ev.on('groups.update', (gs) => this.store.tx(() => gs.forEach((g) => g.subject && this.store.upsertChat({ jid: g.id, name: g.subject, isGroup: true }))));

    sock.ev.on('messages.upsert', ({ messages, type }) => {
      this.store.tx(() => messages.forEach((m) => this.saveMessage(m)));
      if (type === 'notify') this.emit('messages', messages);
    });
  }

  async stop() {
    this.stopped = true;
    try { this.sock?.end(undefined); } catch { /* nada */ }
  }

  async resetAuth() {
    fs.rmSync(this.config.authDir, { recursive: true, force: true });
  }

  async logout() {
    try { await this.sock?.logout(); } catch { /* puede estar desconectado */ }
    await this.stop();
    await this.resetAuth();
    this.store.wipe();
    this.state = 'logged_out';
    this.me = null;
    setTimeout(() => this.start(), 500);
  }

  async requestPairingCode(phone) {
    if (!this.sock) throw new Error('El socket no está iniciado');
    if (this.state === 'open') throw new Error('Ya está vinculado');
    const digits = String(phone).replace(/\D/g, '');
    return this.sock.requestPairingCode(digits);
  }

  async syncGroups() {
    const groups = await this.sock.groupFetchAllParticipating();
    this.store.tx(() => {
      for (const g of Object.values(groups)) this.store.upsertChat({ jid: g.id, name: g.subject, isGroup: true });
    });
  }

  saveContact(c) {
    if (!c?.id) return;
    if (c.lid && c.phoneNumber) this.store.setLid(c.lid, c.phoneNumber);
    if (c.id.endsWith('@lid') && c.phoneNumber) this.store.setLid(c.id, c.phoneNumber);
    const jid = this.store.canonical(c.id, c.phoneNumber);
    this.store.upsertContact({
      jid,
      name: c.name || c.verifiedName || null,
      notify: c.notify || null,
      phone: jid.endsWith('@s.whatsapp.net') ? jid.split('@')[0] : null,
    });
  }

  saveChat(c) {
    if (!c?.id || c.id === 'status@broadcast') return;
    const jid = this.store.canonical(c.id, c.pnJid || c.phoneNumber);
    this.store.upsertChat({
      jid,
      name: c.name || c.subject || null,
      isGroup: !!isJidGroup(jid),
      lastTs: tsOf(c.conversationTimestamp || c.lastMessageRecvTimestamp),
      unread: c.unreadCount ?? undefined,
      archived: c.archived ?? undefined,
    });
  }

  saveMessage(m) {
    const key = m?.key;
    if (!key?.remoteJid || key.remoteJid === 'status@broadcast') return;
    const d = describeMessage(m);
    if (d.skip || (!d.type && !m.message)) return;
    const chat = this.store.canonical(key.remoteJid, key.remoteJidAlt);
    const isGroup = !!isJidGroup(chat);
    const sender = key.fromMe
      ? (this.me?.id || 'yo')
      : this.store.canonical(isGroup ? (key.participant || m.participant) : chat, key.participantAlt) || chat;
    const ts = tsOf(m.messageTimestamp);
    if (!key.fromMe && m.pushName && sender) {
      this.store.upsertContact({ jid: sender, name: null, notify: m.pushName, phone: sender.endsWith('@s.whatsapp.net') ? sender.split('@')[0] : null });
    }
    this.store.upsertChat({ jid: chat, isGroup, lastTs: ts });
    this.store.upsertMessage({
      chat_jid: chat,
      id: key.id,
      from_me: key.fromMe ? 1 : 0,
      sender,
      sender_name: key.fromMe ? 'yo' : (m.pushName || null),
      ts,
      type: d.type,
      text: d.text,
      quoted_id: d.quotedId,
      raw: key.fromMe ? JSON.stringify(m, BufferJSON.replacer) : null,
    });
  }

  async sendText(jid, text, quotedId) {
    if (this.state !== 'open') throw new Error(`WhatsApp no está conectado (estado: ${this.state})`);
    const opts = {};
    if (quotedId) {
      const row = this.store.db.prepare('SELECT chat_jid, id, from_me, sender, text FROM messages WHERE id = ? LIMIT 1').get(quotedId);
      if (row) {
        opts.quoted = {
          key: { remoteJid: row.chat_jid, id: row.id, fromMe: !!row.from_me, participant: isJidGroup(row.chat_jid) ? row.sender : undefined },
          message: { conversation: row.text || '' },
        };
      }
    }
    const sent = await this.sock.sendMessage(jid, { text }, opts);
    if (sent) this.saveMessage(sent);
    return sent;
  }

  async markRead(jid) {
    if (this.state !== 'open') throw new Error('WhatsApp no está conectado');
    const rows = this.store.db.prepare('SELECT id, sender FROM messages WHERE chat_jid = ? AND from_me = 0 ORDER BY ts DESC LIMIT 20').all(jid);
    if (rows.length) {
      await this.sock.readMessages(rows.map((r) => ({ remoteJid: jid, id: r.id, fromMe: false, participant: isJidGroup(jid) ? r.sender : undefined })));
    }
    this.store.upsertChat({ jid, unread: 0 });
    return rows.length;
  }

  async checkNumber(phone) {
    const digits = String(phone).replace(/\D/g, '');
    const [r] = (await this.sock.onWhatsApp(digits)) || [];
    return r?.exists ? r.jid : null;
  }
}
