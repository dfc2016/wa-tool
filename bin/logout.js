import fs from 'fs-extra';
import path from 'path';
import { makeWASocket, useMultiFileAuthState } from '@whiskeysockets/baileys';
import { baileysLogger, log } from '../src/logger.js';
import { parseArgs, USAGE } from '../src/cli.js';

const CLOSE_FALLBACK_TIMEOUT_MS = 10000;

const cliArgs = parseArgs(process.argv.slice(2));
if (cliArgs.help) {
  console.log(USAGE);
  process.exit(0);
}

const config = await fs.readJson(new URL('../config.json', import.meta.url));
const authDir = path.resolve(config.authDir);

if (!cliArgs.yes) {
  log("This will revoke your session on WhatsApp's servers and permanently delete your local credentials.");
  log('You\'ll need to run "npm run login" and re-scan a QR code afterward — this cannot be undone.');
  log('Re-run with --yes (or -y) to confirm: npm run logout -- --yes');
  process.exit(0);
}

if (!(await fs.pathExists(authDir))) {
  log('No auth_info/ folder found — nothing to log out of.');
  process.exit(0);
}

const { state, saveCreds } = await useMultiFileAuthState(authDir);

if (!state.creds?.me) {
  log('No active session found in auth_info/. Purging the folder just in case...');
  await fs.remove(authDir);
  log('Done.');
  process.exit(0);
}

log(`Logging out session: ${state.creds.me.id}`);

// This deliberately does NOT use src/session.js's connect() — that helper
// automatically retries/reconnects when the connection closes, which is
// exactly the wrong behavior here: the server closing the connection after
// logout is success, not a failure to recover from. Also skips unnecessary
// setup queries during teardown, since the socket only needs to live long
// enough to send one logout frame.
const sock = makeWASocket({
  auth: state,
  logger: baileysLogger,
  fireInitQueries: false,
  getMessage: async () => undefined,
  markOnlineOnConnect: false,
});
sock.ev.on('creds.update', saveCreds);

let purged = false;
async function purgeAndExit(code) {
  if (purged) return; // connection can close more than once in edge cases; only purge once
  purged = true;
  await fs.remove(authDir);
  log('Local credentials purged. Run "npm run login" whenever you want to reconnect.');
  process.exit(code);
}

sock.ev.on('connection.update', ({ connection }) => {
  if (connection === 'close') {
    log('Connection closed by the server — logout confirmed.');
    purgeAndExit(0);
  }
});

// Wait for the connection to actually be ready before sending the logout
// frame — sending it too early (before the handshake completes) is
// unreliable. Falls back to purging locally if the connection never opens.
const opened = await new Promise((resolve) => {
  const handler = ({ connection }) => {
    if (connection === 'open') {
      sock.ev.off('connection.update', handler);
      resolve(true);
    }
  };
  sock.ev.on('connection.update', handler);
  setTimeout(() => {
    sock.ev.off('connection.update', handler);
    resolve(false);
  }, CLOSE_FALLBACK_TIMEOUT_MS);
});

if (!opened) {
  log("Couldn't establish a connection to send the logout request.");
  log('Purging local credentials anyway — if the old session is still active on WhatsApp\'s side, unlink it manually from your phone (Linked Devices).');
  await purgeAndExit(1);
} else {
  try {
    await sock.logout('User initiated logout via wa-tool');
    log('Logout request sent — waiting for the server to confirm...');
  } catch (err) {
    log('Could not send the logout request:', err.message);
    log('Purging local credentials anyway — the remote session may still be active until it naturally expires.');
    await purgeAndExit(1);
  }

  // Normally the 'close' handler above fires and purges. This is just a
  // safety net in case logout() resolved but the close event never arrives.
  setTimeout(() => {
    if (!purged) {
      log('No close confirmation received in time — purging local credentials anyway.');
      purgeAndExit(0);
    }
  }, CLOSE_FALLBACK_TIMEOUT_MS);
}
