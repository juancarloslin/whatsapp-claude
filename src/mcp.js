// Herramientas MCP que Claude puede usar sobre la cuenta de WhatsApp.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

const iso = (ts) => (ts ? new Date(ts * 1000).toISOString() : null);
const ok = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] });
const fail = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });

/** Convierte número, JID o nombre en un JID de chat. */
function resolveChat(store, input) {
  const s = String(input || '').trim();
  if (!s) throw new Error('Debe indicar un chat');
  if (s.includes('@')) return store.canonical(s);
  const digits = s.replace(/[\s+\-()]/g, '');
  if (/^\d{7,15}$/.test(digits)) return `${digits}@s.whatsapp.net`;
  const hits = store.listChats({ query: s, limit: 10 });
  const exact = hits.filter((h) => (h.name || '').toLowerCase() === s.toLowerCase());
  if (exact.length === 1) return exact[0].jid;
  if (hits.length === 1) return hits[0].jid;
  if (hits.length === 0) {
    const cs = store.searchContacts({ query: s, limit: 10 });
    if (cs.length === 1) return cs[0].jid;
    if (cs.length > 1) throw new Error(`Varios contactos coinciden con "${s}": ${cs.map((c) => `${c.name || c.notify} (${c.jid})`).join('; ')}`);
    throw new Error(`No encontré ningún chat o contacto "${s}"`);
  }
  throw new Error(`Varios chats coinciden con "${s}": ${hits.map((h) => `${h.name} (${h.jid})`).join('; ')}. Use el JID exacto.`);
}

function sendAllowed(config, jid) {
  if (!config.sendAllowlist.length) return true;
  const num = jid.split('@')[0];
  return config.sendAllowlist.some((a) => a === jid || a.replace(/\D/g, '') === num);
}

export function buildMcpServer({ wa, store, config, version }) {
  const server = new McpServer({ name: 'whatsapp-claude', version });
  const cap = (n) => Math.max(1, Math.min(config.maxResults, n || 20));

  server.registerTool('whatsapp_status', {
    title: 'Estado de WhatsApp',
    description: 'Muestra si la cuenta está vinculada y conectada, y cuántos chats/mensajes hay en el almacén local.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => ok(wa.status()));

  server.registerTool('list_chats', {
    title: 'Listar chats',
    description: 'Lista los chats de WhatsApp más recientes (personas y grupos), con el último mensaje. Permite filtrar por nombre.',
    inputSchema: {
      query: z.string().optional().describe('Texto a buscar en el nombre del chat o número'),
      limit: z.number().int().optional().describe('Cantidad máxima (por defecto 20)'),
      groups_only: z.boolean().optional().describe('Solo grupos'),
      unread_only: z.boolean().optional().describe('Solo chats con mensajes no leídos'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ query, limit, groups_only, unread_only }) => {
    const rows = store.listChats({ query, limit: cap(limit), groupsOnly: groups_only, unreadOnly: unread_only });
    return ok(rows.map((r) => ({ jid: r.jid, name: r.name, group: !!r.is_group, unread: r.unread, last_message_at: iso(r.last_ts), last_message: r.last_text })));
  });

  server.registerTool('get_messages', {
    title: 'Leer mensajes de un chat',
    description: 'Devuelve los mensajes de un chat en orden cronológico. "chat" puede ser un número (595981...), un JID o el nombre del contacto/grupo.',
    inputSchema: {
      chat: z.string().describe('Número, JID o nombre del chat'),
      limit: z.number().int().optional().describe('Cantidad de mensajes (por defecto 30)'),
      before: z.string().optional().describe('Solo mensajes anteriores a esta fecha ISO 8601 (para paginar)'),
      after: z.string().optional().describe('Solo mensajes posteriores a esta fecha ISO 8601'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ chat, limit, before, after }) => {
    try {
      const jid = resolveChat(store, chat);
      const rows = store.getMessages({
        chat: jid, limit: cap(limit || 30),
        beforeTs: before ? Math.floor(Date.parse(before) / 1000) : undefined,
        afterTs: after ? Math.floor(Date.parse(after) / 1000) : undefined,
      });
      return ok({
        chat: jid,
        name: store.displayName(jid),
        messages: rows.map((m) => ({
          id: m.id, at: iso(m.ts), from: m.from_me ? 'yo' : (m.sender_name || store.displayName(m.sender) || m.sender),
          sender_jid: m.from_me ? undefined : m.sender, text: m.text, reply_to: m.quoted_id || undefined,
        })),
      });
    } catch (e) { return fail(e.message); }
  });

  server.registerTool('search_messages', {
    title: 'Buscar mensajes',
    description: 'Busca texto en todos los mensajes guardados (o en un chat concreto).',
    inputSchema: {
      query: z.string().describe('Texto a buscar'),
      chat: z.string().optional().describe('Limitar a este chat (número, JID o nombre)'),
      after: z.string().optional().describe('Solo mensajes posteriores a esta fecha ISO 8601'),
      limit: z.number().int().optional(),
    },
    annotations: { readOnlyHint: true },
  }, async ({ query, chat, after, limit }) => {
    try {
      const rows = store.searchMessages({
        query, chat: chat ? resolveChat(store, chat) : undefined, limit: cap(limit || 30),
        afterTs: after ? Math.floor(Date.parse(after) / 1000) : undefined,
      });
      return ok(rows.map((m) => ({
        chat: m.chat_jid, chat_name: m.chat_name, id: m.id, at: iso(m.ts),
        from: m.from_me ? 'yo' : (m.sender_name || m.sender), text: m.text,
      })));
    } catch (e) { return fail(e.message); }
  });

  server.registerTool('search_contacts', {
    title: 'Buscar contactos',
    description: 'Busca contactos por nombre o número y devuelve su JID.',
    inputSchema: { query: z.string(), limit: z.number().int().optional() },
    annotations: { readOnlyHint: true },
  }, async ({ query, limit }) => ok(store.searchContacts({ query, limit: cap(limit) })));

  if (!config.readOnly) {
    server.registerTool('send_message', {
      title: 'Enviar mensaje',
      description: 'Envía un mensaje de texto de WhatsApp desde la cuenta personal vinculada. Confirme con el usuario el destinatario y el texto antes de enviar.',
      inputSchema: {
        to: z.string().describe('Número con código de país (ej. 595981123456), JID o nombre del chat'),
        text: z.string().min(1).describe('Texto del mensaje'),
        reply_to: z.string().optional().describe('ID del mensaje al que se responde (opcional)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    }, async ({ to, text, reply_to }) => {
      try {
        let jid = resolveChat(store, to);
        if (jid.endsWith('@s.whatsapp.net') && !store.displayName(jid)) {
          const real = await wa.checkNumber(jid.split('@')[0]);
          if (!real) return fail(`El número ${jid.split('@')[0]} no tiene WhatsApp`);
          jid = real;
        }
        if (!sendAllowed(config, jid)) return fail(`El destino ${jid} no está en WA_SEND_ALLOWLIST`);
        const sent = await wa.sendText(jid, text, reply_to);
        return ok({ sent: true, to: jid, name: store.displayName(jid), id: sent?.key?.id });
      } catch (e) { return fail(e.message); }
    });

    server.registerTool('mark_as_read', {
      title: 'Marcar como leído',
      description: 'Marca como leídos los últimos mensajes de un chat (envía confirmación de lectura).',
      inputSchema: { chat: z.string() },
      annotations: { readOnlyHint: false, destructiveHint: false },
    }, async ({ chat }) => {
      try { return ok({ chat: resolveChat(store, chat), marked: await wa.markRead(resolveChat(store, chat)) }); } catch (e) { return fail(e.message); }
    });
  }

  return server;
}
