import fs from 'fs-extra';
import path from 'path';
import { connect } from '../src/session.js';
import { chatDir } from '../src/store.js';
import { log } from '../src/logger.js';
import { parseArgs, USAGE } from '../src/cli.js';
import { matchesChatFilter } from '../src/filters.js';

const cliArgs = parseArgs(process.argv.slice(2));
if (cliArgs.help) {
  console.log(USAGE);
  process.exit(0);
}

const chatFilter = cliArgs.chats ?? [];
if (!chatFilter.length) {
  log('--chats is required — pass the group(s) you want the member list for.');
  console.log(USAGE);
  process.exit(0);
}

const config = await fs.readJson(new URL('../config.json', import.meta.url));
const backupDir = path.resolve(config.backupDir);

const chatsJson = (await fs.pathExists(path.join(backupDir, 'chats.json')))
  ? await fs.readJson(path.join(backupDir, 'chats.json'))
  : {};
const contactsJson = (await fs.pathExists(path.join(backupDir, 'contacts.json')))
  ? await fs.readJson(path.join(backupDir, 'contacts.json'))
  : {};
function nameFor(jid) {
  return contactsJson[jid]?.name || chatsJson[jid]?.name || null;
}

// Only groups have a member list to fetch — filter to known @g.us jids that
// match --chats. This is a lightweight, direct query (not history sync), so
// no need for syncFullHistory here.
const candidateJids = Object.keys(chatsJson).filter((jid) => jid.endsWith('@g.us'));
const targetJids = candidateJids.filter((jid) => matchesChatFilter(jid, nameFor(jid), chatFilter));

if (targetJids.length === 0) {
  log('No known groups matched --chats. Run "npm run list -- <search term>" to check names/JIDs, then try again.');
  process.exit(0);
}

log(`Fetching member list for ${targetJids.length} group(s):`, targetJids.map((jid) => nameFor(jid) || jid).join(', '));

const sock = await connect(config.authDir, { syncFullHistory: false });

function roleLabel(participant) {
  if (participant.admin === 'superadmin') return 'superadmin';
  if (participant.admin === 'admin') return 'admin';
  return 'member';
}

for (const jid of targetJids) {
  const groupName = nameFor(jid) || jid;
  try {
    const metadata = await sock.groupMetadata(jid);
    const members = metadata.participants.map((p) => ({
      id: p.id,
      name: nameFor(p.id) || p.notify || p.name || null,
      role: roleLabel(p),
    }));

    console.log('');
    console.log(`=== ${groupName} (${members.length} member${members.length === 1 ? '' : 's'}) ===`);
    for (const m of members.sort((a, b) => (a.role === b.role ? 0 : a.role === 'member' ? 1 : -1))) {
      const label = m.name || m.id;
      const roleSuffix = m.role === 'member' ? '' : ` [${m.role}]`;
      console.log(`  ${label}${roleSuffix}${m.name ? `   ${m.id}` : ''}`);
    }

    // Persist locally for offline reference, same "everything backed up"
    // philosophy as the rest of the tool. This is a one-shot snapshot, not
    // a live-updating record — re-run this command to refresh it.
    await fs.ensureDir(chatDir(backupDir, jid));
    await fs.writeJson(
      path.join(chatDir(backupDir, jid), 'members.json'),
      { fetchedAt: new Date().toISOString(), groupName, members },
      { spaces: 2 }
    );
  } catch (err) {
    log(`Could not fetch member list for ${groupName}:`, err.message);
  }
}

console.log('');
log('Done. Member lists saved to <chat folder>/members.json for offline reference.');

await sock.end();
process.exit(0);
