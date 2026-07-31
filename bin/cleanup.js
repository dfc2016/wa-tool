import fs from 'fs-extra';
import path from 'path';
import { connect } from '../src/session.js';
import { loadMessages, archiveMessages } from '../src/store.js';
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
const { deleteMedia, actionDelayMs, maxActionsPerRun, archiveBeforeDelete, excludeJids, keywordMatchMode } =
  config.cleanup;

if (!(await fs.pathExists(backupDir))) {
  log('No backup folder found. Run "npm run backup" first so cleanup knows what messages exist.');
  process.exit(1);
}

// CLI flags win over config.json defaults.
const chatFilter = cliArgs.chats ?? config.filters?.chats ?? [];
const keywords = cliArgs.keywords ?? config.filters?.keywords ?? [];
const authorFilter = cliArgs.from ?? config.filters?.from ?? [];
const retentionDays = cliArgs.days ?? config.cleanup.retentionDays;
const mode = keywordMatchMode === 'and' ? 'and' : 'or';

if (chatFilter.length) log('Chat filter active — only cleaning up:', chatFilter.join(', '));
if (authorFilter.length) log('Author filter active — only messages from:', authorFilter.join(', '));
if (keywords.length) {
  log(
    `Keyword filter active (mode: ${mode}) — will also remove messages containing:`,
    keywords.join(', ')
  );
}
if (cliArgs.days !== undefined) log(`Retention override: treating messages older than ${retentionDays} day(s) as old.`);

const cutoffSeconds = Math.floor(Date.now() / 1000) - retentionDays * 24 * 60 * 60;
const excludeSet = new Set(excludeJids || []);

// Load name lookups written by a previous backup run, so --chats and --from
// can match by name and not just raw JID.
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

// A message is eligible for cleanup if it's old enough, OR (if keywords are
// given) if its text matches one of them — "and" mode requires both.
// An empty keyword list never restricts anything; only age applies then.
// The --from author filter is a separate, upstream gate (see below): a
// message must pass it before age/keyword eligibility is even considered.
function isEligible(m) {
  const ageMatch = m.timestamp < cutoffSeconds;
  if (keywords.length === 0) return { eligible: ageMatch, reason: ageMatch ? 'age' : null };
  const keywordMatch = matchesKeywords(m.text, keywords);
  const eligible = mode === 'and' ? ageMatch && keywordMatch : ageMatch || keywordMatch;
  const reason = ageMatch && keywordMatch ? 'age+keyword' : keywordMatch ? 'keyword' : ageMatch ? 'age' : null;
  return { eligible, reason };
}

// Discover chats from the backup folder (one subfolder per chat, plus the
// reserved files/folders we create ourselves).
const RESERVED = new Set(['chats.json', 'contacts.json', path.basename(archiveDir)]);
const entries = await fs.readdir(backupDir);
const chatFolders = [];
for (const entry of entries) {
  if (RESERVED.has(entry)) continue;
  const full = path.join(backupDir, entry);
  if ((await fs.stat(full)).isDirectory()) chatFolders.push(entry);
}

// Build the work list first (before connecting), so we know totals upfront.
const plan = [];
let skippedByFilter = 0;
for (const folder of chatFolders) {
  const messages = await loadMessages(backupDir, folder);
  if (messages.length === 0) continue;
  const jid = messages[0].remoteJid || folder;
  if (excludeSet.has(jid)) continue;
  if (!matchesChatFilter(jid, nameFor(jid), chatFilter, aliasesFor)) {
    skippedByFilter++;
    continue;
  }

  const inScope = messages.filter((m) => matchesAuthorFilter(m, authorFilter, nameFor, aliasesFor));
  const withReason = inScope.map((m) => ({ m, ...isEligible(m) }));
  const old = withReason.filter((r) => r.eligible).map((r) => ({ ...r.m, _reason: r.reason }));
  if (old.length > 0) plan.push({ folder, jid, old });
}

if (chatFilter.length) {
  log(`${plan.length} chat(s) matched the filter (${skippedByFilter} skipped).`);
  if (plan.length === 0) {
    log('No chats matched --chats. Check the names/JIDs and try again (use --help for examples).');
    process.exit(0);
  }
}

const totalOld = plan.reduce((sum, p) => sum + p.old.length, 0);
if (totalOld === 0) {
  log(
    `Nothing matched the cleanup criteria (retention: ${retentionDays} days` +
      `${authorFilter.length ? `, from: ${authorFilter.join(', ')}` : ''}` +
      `${keywords.length ? `, keywords: ${keywords.join(', ')}` : ''}).`
  );
  process.exit(0);
}

log(`Found ${totalOld} eligible messages across ${plan.length} chats.`);
log(`Will delete up to ${maxActionsPerRun} of them this run, ~${actionDelayMs}ms apart.`);

const sock = await connect(config.authDir, { syncFullHistory: false });

let deleted = 0;
let failed = 0;
const reasonCounts = { age: 0, keyword: 0, 'age+keyword': 0 };

outer: for (const { folder, jid, old } of plan) {
  if (archiveBeforeDelete) {
    await archiveMessages(backupDir, archiveDir, folder, old.map((m) => m.id));
  }

  for (const m of old) {
    if (deleted + failed >= maxActionsPerRun) break outer;

    try {
      await sock.chatModify(
        {
          deleteForMe: {
            deleteMedia,
            key: {
              remoteJid: m.remoteJid || jid,
              id: m.id,
              fromMe: m.fromMe,
              ...(m.participant ? { participant: m.participant } : {}),
            },
            timestamp: m.timestamp,
          },
        },
        jid
      );
      deleted++;
      reasonCounts[m._reason] = (reasonCounts[m._reason] || 0) + 1;
    } catch (err) {
      failed++;
      log(`Failed to delete message ${m.id} in ${jid}:`, err.message);
    }

    await new Promise((r) => setTimeout(r, actionDelayMs));
  }
}

log('Cleanup summary:');
log(`  Deleted (delete-for-me): ${deleted}`);
log(`    - by age only:        ${reasonCounts.age}`);
log(`    - by keyword only:    ${reasonCounts.keyword}`);
log(`    - by age + keyword:   ${reasonCounts['age+keyword']}`);
log(`  Failed:                  ${failed}`);
log(`  Archived copies kept at: ${archiveDir}`);
if (totalOld > deleted + failed) {
  log(`  ${totalOld - (deleted + failed)} more eligible messages remain — run cleanup again to continue.`);
}

await sock.end();
process.exit(0);
