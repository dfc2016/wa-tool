import fs from 'fs-extra';
import path from 'path';

/**
 * Chat/contact names arrive from WhatsApp through several different,
 * independent channels — not just one:
 *   - bundled inside 'messaging-history.set' (the initial sync payload)
 *   - live 'chats.upsert' / 'chats.update' events
 *   - live 'contacts.upsert' / 'contacts.update' events
 * Missing any of these means some chats/contacts silently never get a name,
 * which breaks name-based matching for --chats/--from even though the chat
 * genuinely exists.
 *
 * On top of that, WhatsApp's privacy layer means the same person can be
 * identified by two different JIDs — a "@lid" (linked ID) form and the
 * classic "@s.whatsapp.net" phone-number form. A contact's name can attach
 * to one form while a chat/message references the other, so a name learned
 * under one JID needs to be made visible under its alias too.
 *
 * On top of THAT: for an account with thousands of chats, WhatsApp only
 * streams a partial, best-effort slice of your chat/contact list within any
 * one connection session — which slice varies run to run. A single run is
 * never guaranteed to see everything. So this index is designed to persist
 * to disk (chats.json / contacts.json) and be reloaded and merged with on
 * every run, so knowledge accumulates across sessions instead of resetting.
 */
export function createIdentityIndex() {
  const chatsMap = new Map(); // jid -> { name, isGroup }
  const contactsMap = new Map(); // jid -> { name, notify }
  const lidPnPairs = [];

  function mergeInfo(existing, incoming) {
    return {
      name: incoming.name ?? existing?.name ?? null,
      notify: incoming.notify ?? existing?.notify ?? null,
    };
  }

  function upsertChat(chat) {
    if (!chat?.id) return;
    const existing = chatsMap.get(chat.id);
    chatsMap.set(chat.id, {
      name: chat.name ?? existing?.name ?? null,
      isGroup: chat.id.endsWith('@g.us'),
    });
  }

  function upsertContact(c) {
    if (!c?.id) return;
    const info = { name: c.name || c.notify || null, notify: c.notify || null };
    contactsMap.set(c.id, mergeInfo(contactsMap.get(c.id), info));
    if (c.phoneNumber && c.phoneNumber !== c.id) {
      contactsMap.set(c.phoneNumber, mergeInfo(contactsMap.get(c.phoneNumber), info));
    }
    if (c.lid && c.lid !== c.id) {
      contactsMap.set(c.lid, mergeInfo(contactsMap.get(c.lid), info));
    }
  }

  function addLidPnMapping(mapping) {
    if (mapping?.pn && mapping?.lid) lidPnPairs.push({ pn: mapping.pn, lid: mapping.lid });
  }

  function addLidPnMappings(mappings) {
    for (const m of mappings || []) addLidPnMapping(m);
  }

  /** Call once after data collection stops, to cross-fill names across known pn<->lid pairs. */
  function finalize() {
    for (const { pn, lid } of lidPnPairs) {
      const pnInfo = contactsMap.get(pn);
      const lidInfo = contactsMap.get(lid);
      if (pnInfo && !lidInfo) contactsMap.set(lid, pnInfo);
      else if (lidInfo && !pnInfo) contactsMap.set(pn, lidInfo);
    }
  }

  function nameFor(jid) {
    return contactsMap.get(jid)?.name || chatsMap.get(jid)?.name || null;
  }

  /** Wires up every event Baileys uses to deliver chat/contact data. */
  function attach(sock) {
    sock.ev.on('messaging-history.set', ({ chats, contacts, lidPnMappings }) => {
      for (const c of chats || []) upsertChat(c);
      for (const c of contacts || []) upsertContact(c);
      addLidPnMappings(lidPnMappings);
    });
    sock.ev.on('chats.upsert', (chats) => {
      for (const c of chats || []) upsertChat(c);
    });
    sock.ev.on('chats.update', (updates) => {
      for (const u of updates || []) upsertChat(u);
    });
    sock.ev.on('contacts.upsert', (contacts) => {
      for (const c of contacts || []) upsertContact(c);
    });
    sock.ev.on('contacts.update', (updates) => {
      for (const c of updates || []) upsertContact(c);
    });
    sock.ev.on('lid-mapping.update', (mapping) => addLidPnMapping(mapping));
  }

  return { chatsMap, contactsMap, lidPnPairs, upsertChat, upsertContact, addLidPnMappings, finalize, nameFor, attach };
}

/**
 * Loads the persisted lid/pn pairs and builds a simple jid -> [aliasJids]
 * lookup. Used by commands like lookup/cleanup that only read from disk
 * (no live connection, so no fresh lidPnMappings arrive) but still need to
 * bridge "phone number" filters against messages whose stored participant
 * is the @lid form of the same person, or vice versa.
 */
export async function loadAliasMap(backupDir) {
  const lidPnPath = path.join(backupDir, 'lid-pn-map.json');
  const pairs = (await fs.pathExists(lidPnPath)) ? await fs.readJson(lidPnPath) : [];

  const aliases = new Map();
  const add = (jid, alias) => {
    if (!aliases.has(jid)) aliases.set(jid, new Set());
    aliases.get(jid).add(alias);
  };
  for (const { pn, lid } of pairs) {
    if (!pn || !lid) continue;
    add(pn, lid);
    add(lid, pn);
  }

  return (jid) => [...(aliases.get(jid) || [])];
}

/**
 * Loads previously-saved chats.json/contacts.json/lid-pn-map.json (if
 * present) into the index before a run starts, so this run builds on
 * everything ever learned rather than starting from zero. Safe to call even
 * if none of these files exist yet (first run).
 */
export async function loadPersisted(idx, backupDir) {
  const chatsPath = path.join(backupDir, 'chats.json');
  const contactsPath = path.join(backupDir, 'contacts.json');
  const lidPnPath = path.join(backupDir, 'lid-pn-map.json');
  const chats = (await fs.pathExists(chatsPath)) ? await fs.readJson(chatsPath) : {};
  const contacts = (await fs.pathExists(contactsPath)) ? await fs.readJson(contactsPath) : {};
  const lidPnPairs = (await fs.pathExists(lidPnPath)) ? await fs.readJson(lidPnPath) : [];

  for (const [jid, info] of Object.entries(chats)) {
    idx.chatsMap.set(jid, { name: info?.name || null, isGroup: !!info?.isGroup });
  }
  for (const [jid, info] of Object.entries(contacts)) {
    idx.contactsMap.set(jid, { name: info?.name || null, notify: info?.notify || null });
  }
  idx.addLidPnMappings(lidPnPairs);

  return { chatsKnown: Object.keys(chats).length, contactsKnown: Object.keys(contacts).length };
}

/**
 * Writes the full index back to chats.json/contacts.json, overwriting them
 * with the complete merged state (previously-persisted + everything new
 * this run) — this is what makes knowledge accumulate run over run.
 */
export async function savePersisted(idx, backupDir) {
  await fs.ensureDir(backupDir);

  const chatsOut = {};
  for (const [jid, info] of idx.chatsMap.entries()) {
    chatsOut[jid] = { name: info.name || jid, isGroup: !!info.isGroup };
  }
  const contactsOut = {};
  for (const [jid, info] of idx.contactsMap.entries()) {
    contactsOut[jid] = { name: info.name || jid, notify: info.notify || null };
  }
  const seenPairs = new Set();
  const lidPnOut = [];
  for (const { pn, lid } of idx.lidPnPairs) {
    const key = `${pn}|${lid}`;
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);
    lidPnOut.push({ pn, lid });
  }

  await fs.writeJson(path.join(backupDir, 'chats.json'), chatsOut, { spaces: 2 });
  await fs.writeJson(path.join(backupDir, 'contacts.json'), contactsOut, { spaces: 2 });
  await fs.writeJson(path.join(backupDir, 'lid-pn-map.json'), lidPnOut, { spaces: 2 });

  return { chatsSaved: Object.keys(chatsOut).length, contactsSaved: Object.keys(contactsOut).length };
}
