/**
 * Minimal argv parser — no extra dependency needed for these flags.
 * Supports both "--chats=a,b,c" and "--chats a,b,c".
 */
export function parseArgs(argv) {
  const args = { help: false, resync: false, yes: false };
  const listFlags = new Set(['chats', 'keywords', 'from']);

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.help = true;
      continue;
    }
    if (token === '--resync') {
      args.resync = true;
      continue;
    }
    if (token === '--yes' || token === '-y') {
      args.yes = true;
      continue;
    }

    const eqIndex = token.indexOf('=');
    const hasInline = token.startsWith('--') && eqIndex !== -1;
    const flag = hasInline ? token.slice(0, eqIndex) : token;
    if (!flag.startsWith('--')) continue;
    const name = flag.slice(2);

    let value = hasInline ? token.slice(eqIndex + 1) : argv[++i];

    if (listFlags.has(name)) {
      args[name] = splitList(value);
    } else if (name === 'days') {
      const n = Number(value);
      if (!Number.isNaN(n)) args.days = n;
    } else if (name === 'limit') {
      const n = Number(value);
      if (!Number.isNaN(n)) args.limit = n;
    }
  }

  return args;
}

function splitList(value) {
  if (!value) return [];
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export const USAGE = `
Options:
  --chats "Name or JID,Another Name,..."      Only back up / clean up / look up these chats or groups
  --from "Name,+phone,me,others,..."          (cleanup/lookup) Only messages from these authors.
                                               Special values: "me" (your own messages),
                                               "others" (anyone but you)
  --keywords "word,phrase,..."                 (cleanup) Also delete messages containing any
                                               of these, regardless of age
                                               (lookup) Only messages containing any of these
  --days N                                     (cleanup only) Override the configured retention
                                               period for this run (e.g. --days 0 with --from
                                               others to clear everyone else's messages now)
  --limit N                                    (lookup only) Max messages to show per chat
                                               (default 50)
  --resync                                     (backup/list only) Reset the local
                                               accountSyncCounter before connecting, to try to get
                                               a fresh bulk history sync instead of a normal
                                               reconnect. Best-effort — the server decides whether
                                               to actually send one; not guaranteed.
  --yes, -y                                    (logout only) Confirm the logout — it revokes your
                                               session on WhatsApp's servers and deletes your
                                               local auth_info/ credentials. Irreversible; you'll
                                               need to run "npm run login" and re-scan a QR code
                                               afterward.

Examples:
  npm run backup -- --chats "Family Group,+51987654321"
  npm run cleanup -- --chats "Family Group" --keywords "promo code,unsubscribe"
  npm run cleanup -- --chats "Family Group" --from "Bob"
  npm run cleanup -- --chats "Family Group" --from others --days 0
  npm run backup -- --chats "Family Group" --resync
  npm run lookup -- --chats "Family Group" --from "Bob"
  npm run lookup -- --chats "Family Group" --from "Bob" --keywords "invoice"
  npm run members -- --chats "Family Group"
  npm run logout -- --yes
`;
