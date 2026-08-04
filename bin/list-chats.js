import fs from 'fs-extra';
import path from 'path';
import { connect } from '../src/session.js';
import { createIdentityIndex, loadPersisted, savePersisted } from '../src/identity.js';
import { computeStats, recordStatsRun, formatStats, formatStatsDelta } from '../src/stats.js';
import { log } from '../src/logger.js';
import { parseArgs, USAGE } from '../src/cli.js';

const cliArgs = parseArgs(process.argv.slice(2));
if (cliArgs.help) {
  console.log(USAGE);
  process.exit(0);
}

// Positional search term, e.g. "npm run list -- moro" or "npm run list -- --resync moro"
const searchTerm = process.argv.slice(2).find((a) => !a.startsWith('--')) || null;

const config = await fs.readJson(new URL('../config.json', import.meta.url));
const backupDir = path.resolve(config.backupDir);
await fs.ensureDir(backupDir);

const statsBefore = await computeStats(backupDir);

const idx = createIdentityIndex();
const persistedStats = await loadPersisted(idx, backupDir);
if (persistedStats.chatsKnown || persistedStats.contactsKnown) {
  log(
    `Loaded ${persistedStats.chatsKnown} previously-known chats and ${persistedStats.contactsKnown} contacts from earlier runs.`
  );
}
if (cliArgs.resync) {
  log('--resync requested: will try to reset local sync state before connecting (best-effort, not guaranteed).');
}

// We don't need full message history here, just the chat/contact lists —
// those sync as part of the same history-sync stream regardless.
const sock = await connect(config.authDir, { syncFullHistory: true, resync: cliArgs.resync });
idx.attach(sock);

log(`Waiting ${config.backup.historySyncWaitMs}ms to collect your chat/contact list...`);
await new Promise((r) => setTimeout(r, config.backup.historySyncWaitMs));
idx.finalize();

// Persist whatever this session added, on top of what was already known —
// this is what makes repeated runs converge on your full chat list instead
// of each one only seeing a random partial slice.
const saved = await savePersisted(idx, backupDir);
log(`Saved ${saved.chatsSaved} chats and ${saved.contactsSaved} contacts to the known-identity index for future runs.`);

const statsAfter = await computeStats(backupDir);
const statsRun = await recordStatsRun(backupDir, 'list', statsBefore, statsAfter);
log(`Stats before: ${formatStats(statsRun.before)}`);
log(`Stats after:  ${formatStats(statsRun.after)}`);
log(`Stats change: ${formatStatsDelta(statsRun.delta)}`);

const allJids = new Set([...idx.chatsMap.keys(), ...idx.contactsMap.keys()]);
const rows = [...allJids]
  .map((jid) => ({
    jid,
    name: idx.nameFor(jid) || '(no name known)',
    type: jid.endsWith('@g.us') ? 'group' : 'contact',
  }))
  .sort((a, b) => a.name.localeCompare(b.name));

const term = searchTerm?.toLowerCase();
const filtered = term
  ? rows.filter((r) => r.name.toLowerCase().includes(term) || r.jid.toLowerCase().includes(term))
  : rows;

log(
  `Found ${rows.length} known chats/contacts total` +
    (searchTerm ? ` — ${filtered.length} match "${searchTerm}".` : '.')
);
console.log('');
for (const r of filtered) {
  console.log(`[${r.type}]  ${r.name}   ${r.jid}`);
}
if (searchTerm && filtered.length === 0) {
  console.log(
    'No matches yet. Run "npm run list" (no argument) again in a bit — each run adds to what\'s known, so a specific chat may take a few runs to show up on a large account.'
  );
}

await sock.end();
process.exit(0);
