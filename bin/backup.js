import fs from 'fs-extra';
import path from 'path';
import { connect } from '../src/session.js';
import { saveMessage, extractEmbeddedMessages } from '../src/store.js';
import { createIdentityIndex, loadPersisted, savePersisted } from '../src/identity.js';
import { computeStats, recordStatsRun, formatStats, formatStatsDelta } from '../src/stats.js';
import { log } from '../src/logger.js';
import { parseArgs, USAGE } from '../src/cli.js';
import { matchesChatFilter } from '../src/filters.js';

const cliArgs = parseArgs(process.argv.slice(2));
if (cliArgs.help) {
  console.log(USAGE);
  process.exit(0);
}

const config = await fs.readJson(new URL('../config.json', import.meta.url));
const backupDir = path.resolve(config.backupDir);
await fs.ensureDir(backupDir);

const statsBefore = await computeStats(backupDir);

const STATUS_JID = 'status@broadcast';

/**
 * Asks WhatsApp for older messages in a specific chat, repeatedly, using the
 * oldest message we've seen so far as the anchor point — this is Baileys'
 * on-demand history API (sock.fetchMessageHistory), the same mechanism
 * WhatsApp Web uses when you scroll up in a chat. Results land back in the
 * normal 'messaging-history.set' listener, so they end up in `rawMessages`
 * just like anything else. Stops early if a round comes back empty (likely
 * means we've reached the start of the chat) or your phone isn't responding.
 */
async function backfillHistory(sock, jid, rawMessages, displayName, { rounds, batchSize, roundWaitMs }) {
  for (let round = 1; round <= rounds; round++) {
    const forJid = rawMessages.filter((r) => r.jid === jid);
    if (forJid.length === 0) {
      log(`No anchor message yet for ${displayName} — can't request older history without one.`);
      return;
    }

    const oldest = forJid.reduce((a, b) =>
      Number(a.msg.messageTimestamp) < Number(b.msg.messageTimestamp) ? a : b
    );
    const beforeCount = forJid.length;

    log(`Requesting up to ${batchSize} older messages for ${displayName} (round ${round}/${rounds})...`);
    try {
      await sock.fetchMessageHistory(batchSize, oldest.msg.key, Number(oldest.msg.messageTimestamp));
    } catch (err) {
      log(`Could not request more history for ${displayName}:`, err.message);
      return;
    }

    await new Promise((r) => setTimeout(r, roundWaitMs));

    const afterCount = rawMessages.filter((r) => r.jid === jid).length;
    const added = afterCount - beforeCount;
    if (added === 0) {
      log(`No further history came back for ${displayName} — likely reached the start of the chat.`);
      return;
    }
    log(`Got ${added} more messages for ${displayName}.`);
  }
}

// CLI flag wins over config.json default.
const chatFilter = cliArgs.chats ?? config.filters?.chats ?? [];
if (chatFilter.length) {
  log('Chat filter active — only backing up:', chatFilter.join(', '));
}
if (cliArgs.resync) {
  log('--resync requested: will try to reset local sync state before connecting (best-effort, not guaranteed).');
}

// Everything is buffered in memory for the duration of the sync window and
// written to disk at the end. This is what lets us filter by chat *name*
// reliably: chat/contact names and messages can arrive in any order, and
// through several different event channels (see src/identity.js), so we
// can't safely decide "does this match?" until we've seen everything.
const idx = createIdentityIndex();
const persistedStats = await loadPersisted(idx, backupDir);
if (persistedStats.chatsKnown || persistedStats.contactsKnown) {
  log(
    `Loaded ${persistedStats.chatsKnown} previously-known chats and ${persistedStats.contactsKnown} contacts from earlier runs.`
  );
}
const rawMessages = []; // { jid, msg }

// Small helper so every message source (real messages, and embedded
// chat-list previews) gets the same validity checks and lands in the same
// place.
function pushMessage(jid, msg) {
  if (!jid || jid === STATUS_JID || !msg?.message) return;
  rawMessages.push({ jid, msg });
}

// Chat-list entries can carry a small embedded "last message" preview even
// when nothing for that chat has come through the normal message stream —
// this matters a lot on large accounts, where a specific chat's own
// messages may simply not be part of this session's thin sync slice, but
// the chat entry itself almost always is. We use these as a fallback anchor
// so the backfill step below has something to work with even then.
function pushEmbeddedFromChats(chats) {
  for (const chat of chats || []) {
    for (const { jid, msg } of extractEmbeddedMessages(chat)) pushMessage(jid, msg);
  }
}

/** Same message can now legitimately arrive via two paths (real sync + embedded chat preview) — keep one. */
function dedupeMessages(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    const key = `${entry.jid}:${entry.msg.key?.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

const sock = await connect(config.authDir, { syncFullHistory: true, resync: cliArgs.resync });
idx.attach(sock);

sock.ev.on('messaging-history.set', ({ messages, chats }) => {
  for (const msg of messages || []) {
    pushMessage(msg.key?.remoteJid, msg);
  }
  pushEmbeddedFromChats(chats);
  if (messages?.length) {
    log(`Received ${messages.length} more messages from history sync (buffered: ${rawMessages.length})`);
  }
});

sock.ev.on('messages.upsert', ({ messages }) => {
  for (const msg of messages || []) {
    pushMessage(msg.key?.remoteJid, msg);
  }
});

sock.ev.on('chats.upsert', (chats) => pushEmbeddedFromChats(chats));
sock.ev.on('chats.update', (updates) => pushEmbeddedFromChats(updates));

log(`Waiting ${config.backup.historySyncWaitMs}ms to collect history sync data...`);
await new Promise((r) => setTimeout(r, config.backup.historySyncWaitMs));
idx.finalize();

// Decide which jids are in scope, considering every jid we've seen anywhere
// (chat list, contact list, or as a message sender) against the filter.
const allJids = new Set([...idx.chatsMap.keys(), ...idx.contactsMap.keys(), ...rawMessages.map((r) => r.jid)]);
const allowedJids = new Set(
  [...allJids].filter((jid) => matchesChatFilter(jid, idx.nameFor(jid), chatFilter))
);

if (chatFilter.length) {
  log(`${allowedJids.size} of ${allJids.size} known chats matched the filter.`);
  if (allowedJids.size === 0) {
    log('No chats matched --chats. Run "npm run list -- <search term>" to see exact known names/JIDs, then try again.');
  }
}

// The initial history sync only sends a thin slice of recent messages
// spread across ALL your chats, not full history for any one chat. To get
// more of a specific chat's older messages, we have to explicitly ask for
// it — the same "load more" mechanism WhatsApp Web uses when you scroll up.
// Only worth doing when --chats narrows things to a small, specific set.
if (chatFilter.length && config.backup.backfillTargetedChats && allowedJids.size > 0) {
  for (const jid of allowedJids) {
    await backfillHistory(sock, jid, rawMessages, idx.nameFor(jid) || jid, {
      rounds: config.backup.backfillRounds,
      batchSize: config.backup.backfillBatchSize,
      roundWaitMs: config.backup.backfillRoundWaitMs,
    });
  }
}

let messageCount = 0;
let mediaCount = 0;

// Always persist the FULL merged identity index (previously known + newly
// discovered this run), regardless of --chats — this is what lets the known
// set of chats/contacts keep growing across separate runs instead of only
// reflecting whatever this one session happened to see.
const saved = await savePersisted(idx, backupDir);

// These counts are just for the summary below: how many of the persisted
// chats/contacts are ones this run's filter actually matched.
const chatCount = [...idx.chatsMap.keys()].filter((jid) => allowedJids.has(jid)).length;
const contactCount = [...idx.contactsMap.keys()].filter((jid) => allowedJids.has(jid)).length;

for (const { jid, msg } of dedupeMessages(rawMessages)) {
  if (!allowedJids.has(jid)) continue;
  const record = await saveMessage(backupDir, jid, msg, { downloadMedia: config.backup.downloadMedia });
  messageCount++;
  if (record.mediaFile) mediaCount++;
}

log('Backup summary:');
log(`  Chats known in total:    ${saved.chatsSaved} (${chatCount} matched this run's filter)`);
log(`  Contacts known in total: ${saved.contactsSaved} (${contactCount} matched this run's filter)`);
log(`  Messages saved:          ${messageCount}`);
log(`  Media files saved:       ${mediaCount}`);
log(`Backup folder: ${backupDir}`);

const statsAfter = await computeStats(backupDir);
const statsRun = await recordStatsRun(backupDir, 'backup', statsBefore, statsAfter);
log(`Stats before: ${formatStats(statsRun.before)}`);
log(`Stats after:  ${formatStats(statsRun.after)}`);
log(`Stats change: ${formatStatsDelta(statsRun.delta)}`);
log(`Full stats history saved to ${path.join(backupDir, 'stats.json')}`);

await sock.end();
process.exit(0);
