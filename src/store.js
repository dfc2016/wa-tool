import fs from 'fs-extra';
import path from 'path';
import { downloadMediaMessage } from '@whiskeysockets/baileys';
import { baileysLogger, log } from './logger.js';

// WhatsApp JIDs contain characters that aren't safe in folder names (e.g. "@").
export function safeName(jid) {
  return jid.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function chatDir(backupDir, jid) {
  return path.join(backupDir, safeName(jid));
}

export function messagesFile(backupDir, jid) {
  return path.join(chatDir(backupDir, jid), 'messages.jsonl');
}

export function mediaDir(backupDir, jid) {
  return path.join(chatDir(backupDir, jid), 'media');
}

/**
 * Some chat-list entries embed a small snippet of recent message(s) — used
 * for the chat-list preview / "last message" display — even when nothing
 * for that chat has arrived through the normal message-sync stream. This
 * matters because on a large account, a specific chat's actual messages may
 * never show up in a given session's thin sync slice, but the chat entry
 * itself (arriving via 'messaging-history.set', 'chats.upsert', or
 * 'chats.update') almost always does. Used as a fallback anchor for
 * on-demand history requests when nothing else is known about a chat yet.
 */
export function extractEmbeddedMessages(chat) {
  if (!chat?.id || !Array.isArray(chat.messages)) return [];
  const out = [];
  for (const wrapper of chat.messages) {
    const msg = wrapper?.message;
    if (msg?.message && msg.key) out.push({ jid: msg.key.remoteJid || chat.id, msg });
  }
  return out;
}

/** Best-effort plain-text extraction from a WhatsApp message object. */
export function extractText(message) {
  const m = message?.message;
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ''
  );
}

const MEDIA_TYPES = {
  imageMessage: { kind: 'image', ext: 'jpg' },
  videoMessage: { kind: 'video', ext: 'mp4' },
  audioMessage: { kind: 'audio', ext: 'ogg' },
  documentMessage: { kind: 'document', ext: 'bin' },
  stickerMessage: { kind: 'sticker', ext: 'webp' },
};

export function getMediaInfo(message) {
  const m = message?.message;
  if (!m) return null;
  for (const [msgKey, info] of Object.entries(MEDIA_TYPES)) {
    if (m[msgKey]) {
      const fileName = m[msgKey].fileName;
      const ext = (fileName && path.extname(fileName).replace('.', '')) || info.ext;
      return { kind: info.kind, ext };
    }
  }
  return null;
}

/**
 * Appends one message as a JSON line to that chat's backup file, downloading
 * and saving media alongside it if present. Idempotent-ish: re-running a
 * backup will append duplicate lines for messages already seen, so callers
 * that care about de-duplication should track seen ids separately.
 */
export async function saveMessage(backupDir, jid, msg, { downloadMedia = true } = {}) {
  await fs.ensureDir(chatDir(backupDir, jid));

  const record = {
    id: msg.key?.id,
    remoteJid: msg.key?.remoteJid || jid,
    // Group-message sender identity can show up in either place depending
    // on how the message arrived — key.participant is the usual spot, but
    // WebMessageInfo also carries its own top-level `participant` field,
    // which some sync paths (notably the embedded chat-preview fallback)
    // populate instead. Missing this meant sender attribution silently
    // failed for messages sourced that way, even though the data was there.
    participant: msg.key?.participant || msg.participant || null,
    pushName: msg.pushName || null, // sender's self-set display name — useful when they're not a saved contact
    fromMe: !!msg.key?.fromMe,
    timestamp: Number(msg.messageTimestamp) || Math.floor(Date.now() / 1000),
    text: extractText(msg),
    mediaFile: null,
  };

  const mediaInfo = getMediaInfo(msg);
  if (mediaInfo && downloadMedia) {
    try {
      const buffer = await downloadMediaMessage(
        msg,
        'buffer',
        {},
        { logger: baileysLogger }
      );
      const fileName = `${record.id}.${mediaInfo.ext}`;
      await fs.ensureDir(mediaDir(backupDir, jid));
      await fs.writeFile(path.join(mediaDir(backupDir, jid), fileName), buffer);
      record.mediaFile = path.join('media', fileName);
      record.mediaKind = mediaInfo.kind;
    } catch (err) {
      log(`Could not download media for message ${record.id} in ${jid}:`, err.message);
    }
  }

  await fs.appendFile(messagesFile(backupDir, jid), JSON.stringify(record) + '\n');
  return record;
}

/**
 * Reads back all locally-backed-up messages for a chat. If the same message
 * id was appended more than once (e.g. an older sync captured incomplete
 * data and a later one filled it in), the most recently-appended record
 * wins — this lets a corrected re-sync take effect without needing to edit
 * or clear the underlying file.
 */
export async function loadMessages(backupDir, jid) {
  const file = messagesFile(backupDir, jid);
  if (!(await fs.pathExists(file))) return [];
  const content = await fs.readFile(file, 'utf8');
  const byId = new Map();
  for (const line of content.split('\n')) {
    if (!line) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record?.id) byId.set(record.id, record);
  }
  return [...byId.values()];
}

/**
 * Moves a set of messages (by id) out of the "active" messages.jsonl for a
 * chat and into a permanent archive folder, copying any media along with
 * them. Used right before we delete those same messages from WhatsApp, so
 * you always have a local copy of anything the cleanup step removes.
 */
export async function archiveMessages(backupDir, archiveDir, jid, ids) {
  const idSet = new Set(ids);
  const all = await loadMessages(backupDir, jid);
  const toArchive = all.filter((m) => idSet.has(m.id));
  const toKeep = all.filter((m) => !idSet.has(m.id));

  if (toArchive.length === 0) return;

  const archiveChatDir = chatDir(archiveDir, jid);
  await fs.ensureDir(archiveChatDir);
  const archiveFile = path.join(archiveChatDir, 'messages.jsonl');
  const lines = toArchive.map((m) => JSON.stringify(m)).join('\n') + '\n';
  await fs.appendFile(archiveFile, lines);

  for (const m of toArchive) {
    if (m.mediaFile) {
      const src = path.join(chatDir(backupDir, jid), m.mediaFile);
      const dest = path.join(archiveChatDir, m.mediaFile);
      if (await fs.pathExists(src)) {
        await fs.ensureDir(path.dirname(dest));
        await fs.move(src, dest, { overwrite: true });
      }
    }
  }

  // Rewrite the active log without the now-archived messages.
  const rewritten = toKeep.map((m) => JSON.stringify(m)).join('\n');
  await fs.writeFile(messagesFile(backupDir, jid), rewritten.length ? rewritten + '\n' : '');
}

export async function saveJsonMerge(filePath, updates) {
  await fs.ensureDir(path.dirname(filePath));
  let existing = {};
  if (await fs.pathExists(filePath)) {
    try {
      existing = await fs.readJson(filePath);
    } catch {
      existing = {};
    }
  }
  const merged = { ...existing, ...updates };
  await fs.writeJson(filePath, merged, { spaces: 2 });
  return merged;
}
