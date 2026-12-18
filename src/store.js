// Almacén local de chats, contactos y mensajes en SQLite (node:sqlite, sin módulos nativos).
import { DatabaseSync } from 'node:sqlite';

export class Store {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS chats (
        jid TEXT PRIMARY KEY,
        name TEXT,
        is_group INTEGER NOT NULL DEFAULT 0,
        last_ts INTEGER NOT NULL DEFAULT 0,
        unread INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS contacts (
        jid TEXT PRIMARY KEY,
        name TEXT,
        notify TEXT,
        phone TEXT
      );
      CREATE TABLE IF NOT EXISTS lid_map (
        lid TEXT PRIMARY KEY,
        pn TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        chat_jid TEXT NOT NULL,
        id TEXT NOT NULL,
        from_me INTEGER NOT NULL,
        sender TEXT,
        sender_name TEXT,
        ts INTEGER NOT NULL,
        type TEXT,
        text TEXT,
        quoted_id TEXT,
        raw TEXT,
        PRIMARY KEY (chat_jid, id)
      );
      CREATE INDEX IF NOT EXISTS idx_messages_chat_ts ON messages(chat_jid, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages(ts DESC);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
    `);
    this.q = {
      upsertChat: this.db.prepare(`
        INSERT INTO chats (jid, name, is_group, last_ts, unread, archived)
        VALUES (:jid, :name, :is_group, :last_ts, :unread, :archived)
        ON CONFLICT(jid) DO UPDATE SET
          name = COALESCE(excluded.name, chats.name),
          is_group = MAX(chats.is_group, excluded.is_group),
          last_ts = MAX(chats.last_ts, excluded.last_ts),
          unread = COALESCE(:unread_set, chats.unread),
          archived = COALESCE(:archived_set, chats.archived)`),
      upsertContact: this.db.prepare(`
        INSERT INTO contacts (jid, name, notify, phone) VALUES (:jid, :name, :notify, :phone)
        ON CONFLICT(jid) DO UPDATE SET
          name = COALESCE(excluded.name, contacts.name),
          notify = COALESCE(excluded.notify, contacts.notify),
          phone = COALESCE(excluded.phone, contacts.phone)`),
      upsertLid: this.db.prepare(`INSERT INTO lid_map (lid, pn) VALUES (?, ?) ON CONFLICT(lid) DO UPDATE SET pn = excluded.pn`),
      getLid: this.db.prepare(`SELECT pn FROM lid_map WHERE lid = ?`),
      upsertMsg: this.db.prepare(`
        INSERT INTO messages (chat_jid, id, from_me, sender, sender_name, ts, type, text, quoted_id, raw)
        VALUES (:chat_jid, :id, :from_me, :sender, :sender_name, :ts, :type, :text, :quoted_id, :raw)
        ON CONFLICT(chat_jid, id) DO UPDATE SET
          text = COALESCE(excluded.text, messages.text),
          type = COALESCE(excluded.type, messages.type),
          sender_name = COALESCE(excluded.sender_name, messages.sender_name),
          raw = COALESCE(excluded.raw, messages.raw)`),
      getRaw: this.db.prepare(`SELECT raw FROM messages WHERE id = ? AND raw IS NOT NULL LIMIT 1`),
      setMeta: this.db.prepare(`INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`),
      getMeta: this.db.prepare(`SELECT v FROM meta WHERE k = ?`),
    };
  }

  tx(fn) {
    this.db.exec('BEGIN');
    try { fn(); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  setLid(lid, pn) { if (lid && pn) this.q.upsertLid.run(lid, pn); }
  pnForLid(lid) { return this.q.getLid.get(lid)?.pn || null; }

  /** Devuelve el JID canónico: el número (@s.whatsapp.net) si se conoce, si no el original. */
  canonical(jid, alt) {
    if (!jid) return jid;
    if (jid.endsWith('@lid')) {
      if (alt && alt.endsWith('@s.whatsapp.net')) { this.setLid(jid, alt); return alt; }
      return this.pnForLid(jid) || jid;
    }
    return jid;
  }

  upsertChat({ jid, name = null, isGroup = false, lastTs = 0, unread, archived }) {
    this.q.upsertChat.run({
      jid, name, is_group: isGroup ? 1 : 0, last_ts: lastTs || 0,
      unread: unread ?? 0, archived: archived ? 1 : 0,
      unread_set: unread ?? null, archived_set: archived === undefined ? null : (archived ? 1 : 0),
    });
  }

  upsertContact({ jid, name = null, notify = null, phone = null }) {
    this.q.upsertContact.run({ jid, name, notify, phone });
  }

  upsertMessage(m) { this.q.upsertMsg.run(m); }
  getRawMessage(id) { const r = this.q.getRaw.get(id); return r ? JSON.parse(r.raw) : undefined; }
  setMeta(k, v) { this.q.setMeta.run(k, String(v)); }
  getMeta(k) { return this.q.getMeta.get(k)?.v ?? null; }

  displayName(jid) {
    const c = this.db.prepare(`SELECT name, notify FROM contacts WHERE jid = ?`).get(jid);
    const ch = this.db.prepare(`SELECT name FROM chats WHERE jid = ?`).get(jid);
    return c?.name || ch?.name || c?.notify || null;
  }

  listChats({ query, limit = 20, groupsOnly = false, unreadOnly = false }) {
    const where = [];
    const params = {};
    if (query) {
      where.push(`(c.name LIKE :q OR ct.name LIKE :q OR ct.notify LIKE :q OR c.jid LIKE :q)`);
      params.q = `%${query}%`;
    }
    if (groupsOnly) where.push('c.is_group = 1');
    if (unreadOnly) where.push('c.unread > 0');
    params.limit = limit;
    return this.db.prepare(`
      SELECT c.jid, COALESCE(c.name, ct.name, ct.notify) AS name, c.is_group, c.last_ts, c.unread,
        (SELECT text FROM messages m WHERE m.chat_jid = c.jid ORDER BY ts DESC LIMIT 1) AS last_text
      FROM chats c LEFT JOIN contacts ct ON ct.jid = c.jid
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY c.last_ts DESC LIMIT :limit`).all(params);
  }

  getMessages({ chat, limit = 30, beforeTs, afterTs }) {
    const params = { chat, limit };
    let extra = '';
    if (beforeTs) { extra += ' AND ts < :before'; params.before = beforeTs; }
    if (afterTs) { extra += ' AND ts > :after'; params.after = afterTs; }
    const rows = this.db.prepare(`
      SELECT id, from_me, sender, sender_name, ts, type, text, quoted_id FROM messages
      WHERE chat_jid = :chat ${extra} ORDER BY ts DESC LIMIT :limit`).all(params);
    return rows.reverse();
  }

  searchMessages({ query, chat, limit = 30, afterTs }) {
    const params = { q: `%${query}%`, limit };
    let extra = '';
    if (chat) { extra += ' AND m.chat_jid = :chat'; params.chat = chat; }
    if (afterTs) { extra += ' AND m.ts > :after'; params.after = afterTs; }
    return this.db.prepare(`
      SELECT m.chat_jid, COALESCE(c.name, ct.name, ct.notify) AS chat_name, m.id, m.from_me, m.sender,
             m.sender_name, m.ts, m.type, m.text
      FROM messages m LEFT JOIN chats c ON c.jid = m.chat_jid LEFT JOIN contacts ct ON ct.jid = m.chat_jid
      WHERE m.text LIKE :q ${extra} ORDER BY m.ts DESC LIMIT :limit`).all(params);
  }

  searchContacts({ query, limit = 20 }) {
    const q = `%${query}%`;
    return this.db.prepare(`
      SELECT jid, name, notify, phone FROM contacts
      WHERE name LIKE :q OR notify LIKE :q OR jid LIKE :q OR phone LIKE :q
      UNION
      SELECT jid, name, NULL, NULL FROM chats WHERE name LIKE :q AND jid NOT IN (SELECT jid FROM contacts)
      LIMIT :limit`).all({ q, limit });
  }

  stats() {
    const one = (sql) => this.db.prepare(sql).get().n;
    return {
      chats: one('SELECT COUNT(*) n FROM chats'),
      contacts: one('SELECT COUNT(*) n FROM contacts'),
      messages: one('SELECT COUNT(*) n FROM messages'),
    };
  }

  wipe() {
    this.db.exec('DELETE FROM messages; DELETE FROM chats; DELETE FROM contacts; DELETE FROM lid_map; DELETE FROM meta;');
  }
}
