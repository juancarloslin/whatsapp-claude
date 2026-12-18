import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { WhatsApp, describeMessage } from '../src/wa.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wac-'));
const store = new Store(path.join(tmp, 'db.sqlite'));
const wa = new WhatsApp({ logLevel: 'silent', authDir: path.join(tmp, 'auth') }, store);
wa.me = { id: '595900000000@s.whatsapp.net' };

test('describeMessage extrae texto de distintos tipos', () => {
  assert.equal(describeMessage({ message: { conversation: 'hola' } }).text, 'hola');
  assert.equal(describeMessage({ message: { extendedTextMessage: { text: 'link', contextInfo: { stanzaId: 'Q1' } } } }).quotedId, 'Q1');
  assert.match(describeMessage({ message: { imageMessage: { caption: 'foto' } } }).text, /\[imagen\] foto/);
  assert.equal(describeMessage({ message: { protocolMessage: {} } }).skip, true);
});

test('mensajes con LID se guardan bajo el número de teléfono', () => {
  wa.saveMessage({
    key: { remoteJid: '1234@lid', remoteJidAlt: '595981111111@s.whatsapp.net', id: 'M1', fromMe: false },
    message: { conversation: 'Hola Juan Carlos' }, messageTimestamp: 1700000000, pushName: 'Ana',
  });
  wa.saveMessage({
    key: { remoteJid: '1234@lid', id: 'M2', fromMe: true },
    message: { conversation: 'Hola Ana' }, messageTimestamp: 1700000010,
  });
  const msgs = store.getMessages({ chat: '595981111111@s.whatsapp.net' });
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].text, 'Hola Juan Carlos');
  assert.equal(msgs[1].from_me, 1);
  assert.equal(store.displayName('595981111111@s.whatsapp.net'), 'Ana');
});

test('chats, búsqueda y grupos', () => {
  wa.saveChat({ id: '120363000@g.us', name: 'Sistemas Monalisa', conversationTimestamp: 1700000100 });
  wa.saveMessage({
    key: { remoteJid: '120363000@g.us', participant: '595982222222@s.whatsapp.net', id: 'G1', fromMe: false },
    message: { conversation: 'servidor caído' }, messageTimestamp: 1700000100, pushName: 'Luis',
  });
  const chats = store.listChats({ limit: 10 });
  assert.equal(chats[0].jid, '120363000@g.us');
  assert.equal(chats[0].is_group, 1);
  assert.equal(store.searchMessages({ query: 'caído' }).length, 1);
  assert.equal(store.listChats({ query: 'Monalisa', limit: 5 }).length, 1);
  assert.equal(store.searchContacts({ query: 'Ana' })[0].jid, '595981111111@s.whatsapp.net');
});
