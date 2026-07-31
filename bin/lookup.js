import fs from 'fs-extra';
import path from 'path';
import { loadMessages } from '../src/store.js';
import { loadAliasMap } from '../src/identity.js';
import { log } from '../src/logger.js';
import { parseArgs, USAGE } from '../src/cli.js';
import { matchesChatFilter, matchesKeywords, matchesAuthorFilter } from '../src/filters.js';

const cliArgs = parseArgs(process.argv.slice(2));
if (cliArgs.help) {
  console.log(USAGE);
  process.exit(0);
}

const config = await fs.readJson(new URL('../config.json', import.meta.url));
const backupDir = path.resolve(config.backupDir);
const archiveDir = path.resolve(config.deletedArchiveDir);

if (!(await fs.pathExists(backupDir))) {
  log('No backup folder found. Run "npm run backup" first so lookup has something to search.');
  process.exit(1);
}

const chatFilter = cliArgs.chats ?? [];
const authorFilter = cliArgs.from ?? [];
const keywords = cliArgs.keywords ?? [];
const limit = cliArgs.limit ?? 50;

if (!chatFilter.length && !authorFilter.length && !keywords.length) {
  log('Nothing to search for — pass at least one of --chats, --from, or --keywords.');
  console.log(USAGE);
  process.exit(0);
}

// This is a pure local, read-only query over what's already backed up — no
// connection to WhatsApp is made, nothing is deleted or modified.
if (chatFilter.length) log('Chat filter active — only searching:', chatFilter.join(', '));
if (authorFilter.length) log('Author filter active — only messages from:', authorFilter.join(', '));
if (keywords.length) log('Keyword filter active — only messages containing:', keywords.join(', '));

const chatsJson = (await fs.pathExists(path.join(backupDir, 'chats.json')))
  ? await fs.readJson(path.join(backupDir, 'chats.json'))
  : {};
const contactsJson = (await fs.pathExists(path.join(backupDir, 'contacts.json')))
  ? await fs.readJson(path.join(backupDir, 'contacts.json'))
  : {};
function nameFor(jid) {
  return contactsJson[jid]?.name || chatsJson[jid]?.name || jid;
}

const aliasesFor = await loadAliasMap(backupDir);

function senderLabel(m) {
  if (m.fromMe) return 'You';
  const authorJid = m.participant || m.remoteJid;
  const known = nameFor(authorJid);
  // nameFor() falls back to returning the raw jid itself when nothing is
  // known — prefer the sender's own self-set display name over that, if we
  // captured one, since it's more readable than a bare JID.
  if (known === authorJid && m.pushName) return m.pushName;
  return known;
}

function formatTimestamp(unixSeconds) {
  return new Date(unixSeconds * 1000).toISOString().replace('T', ' ').slice(0, 19);
}

const RESERVED = new Set(['chats.json', 'contacts.json', path.basename(archiveDir)]);
const entries = await fs.readdir(backupDir);
const chatFolders = [];
for (const entry of entries) {
  if (RESERVED.has(entry)) continue;
  const full = path.join(backupDir, entry);
  if ((await fs.stat(full)).isDirectory()) chatFolders.push(entry);
}

let totalMatches = 0;
let chatsWithMatches = 0;

for (const folder of chatFolders) {
  const messages = await loadMessages(backupDir, folder);
  if (messages.length === 0) continue;
  const jid = messages[0].remoteJid || folder;
  if (!matchesChatFilter(jid, nameFor(jid), chatFilter, aliasesFor)) continue;

  const matched = messages
    .filter((m) => matchesAuthorFilter(m, authorFilter, nameFor, aliasesFor))
    .filter((m) => keywords.length === 0 || matchesKeywords(m.text, keywords))
    .sort((a, b) => a.timestamp - b.timestamp);

  if (matched.length === 0) continue;

  chatsWithMatches++;
  totalMatches += matched.length;

  console.log('');
  console.log(`=== ${nameFor(jid)} (${matched.length} match${matched.length === 1 ? '' : 'es'}) ===`);
  const shown = matched.slice(-limit); // most recent `limit` messages
  if (shown.length < matched.length) {
    console.log(`  (showing the most recent ${limit} of ${matched.length} — use --limit to see more)`);
  }
  for (const m of shown) {
    const text = m.text || (m.mediaFile ? `[${m.mediaKind || 'media'}]` : '[no text content]');
    console.log(`  [${formatTimestamp(m.timestamp)}] ${senderLabel(m)}: ${text}`);
  }
}

console.log('');
if (totalMatches === 0) {
  log('No matching messages found in your local backup.');
} else {
  log(`Found ${totalMatches} matching message(s) across ${chatsWithMatches} chat(s).`);
}
