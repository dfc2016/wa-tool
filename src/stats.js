import fs from 'fs-extra';
import path from 'path';
import { loadMessages } from './store.js';

const RESERVED_FILES = new Set(['chats.json', 'contacts.json', 'lid-pn-map.json', 'stats.json']);

/**
 * Snapshots the current local backup state: how many 1:1 chats, groups,
 * contacts, and total messages are known/saved right now. Reads only what's
 * already on disk — no connection to WhatsApp, safe to call at any time.
 */
export async function computeStats(backupDir, archiveDirBasename = '_deleted-archive') {
  const chatsPath = path.join(backupDir, 'chats.json');
  const contactsPath = path.join(backupDir, 'contacts.json');
  const chats = (await fs.pathExists(chatsPath)) ? await fs.readJson(chatsPath) : {};
  const contacts = (await fs.pathExists(contactsPath)) ? await fs.readJson(contactsPath) : {};

  const chatEntries = Object.values(chats);
  const groups = chatEntries.filter((c) => c?.isGroup).length;
  const individualChats = chatEntries.length - groups;

  let messages = 0;
  if (await fs.pathExists(backupDir)) {
    const entries = await fs.readdir(backupDir);
    for (const entry of entries) {
      if (RESERVED_FILES.has(entry) || entry === archiveDirBasename) continue;
      const full = path.join(backupDir, entry);
      if (!(await fs.stat(full)).isDirectory()) continue;
      const msgs = await loadMessages(backupDir, entry);
      messages += msgs.length;
    }
  }

  return { chats: individualChats, groups, contacts: Object.keys(contacts).length, messages };
}

function diffStats(before, after) {
  const out = {};
  for (const key of Object.keys(after)) {
    out[key] = after[key] - (before[key] ?? 0);
  }
  return out;
}

/**
 * Appends one run's before/after/delta to a persistent history file
 * (backups/stats.json), creating it on first use. Returns the recorded
 * entry (includes the computed delta) for immediate display.
 */
export async function recordStatsRun(backupDir, command, before, after) {
  const statsPath = path.join(backupDir, 'stats.json');
  const history = (await fs.pathExists(statsPath)) ? await fs.readJson(statsPath) : [];

  const entry = {
    command,
    timestamp: new Date().toISOString(),
    before,
    after,
    delta: diffStats(before, after),
  };
  history.push(entry);

  await fs.ensureDir(backupDir);
  await fs.writeJson(statsPath, history, { spaces: 2 });
  return entry;
}

export function formatStats(stats) {
  return `chats: ${stats.chats}, groups: ${stats.groups}, contacts: ${stats.contacts}, messages: ${stats.messages}`;
}

function formatDelta(n) {
  if (n > 0) return `+${n}`;
  return `${n}`;
}

export function formatStatsDelta(delta) {
  return `chats: ${formatDelta(delta.chats)}, groups: ${formatDelta(delta.groups)}, contacts: ${formatDelta(delta.contacts)}, messages: ${formatDelta(delta.messages)}`;
}
