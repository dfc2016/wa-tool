import { makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers } from '@whiskeysockets/baileys';
import qrcodeTerminal from 'qrcode-terminal';
import { baileysLogger, log } from './logger.js';

const MAX_RECONNECT_ATTEMPTS = 5;
const RECONNECT_DELAY_MS = 1500;

/**
 * Baileys only waits for (and the server only pushes) the big bulk
 * chat/contact/message sync on the very first connection after pairing —
 * tracked locally via authState.creds.accountSyncCounter, which starts at 0
 * and gets incremented once that first sync completes. Every connection
 * after that skips waiting for a sync notification entirely, since the
 * server assumes the device already has what it needs.
 *
 * --resync resets this local counter back to 0 before connecting, so
 * Baileys *tries* to wait for a fresh sync notification again. Whether the
 * server actually sends one is the server's call, not something this reset
 * can force — it's tracked server-side too, so this is a best-effort nudge,
 * not a guaranteed fresh sync. If the server doesn't cooperate, the counter
 * will just get incremented again once this connection completes normally.
 */
async function resetAccountSyncCounter(authDir) {
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  const previous = state.creds.accountSyncCounter || 0;
  if (previous > 0) {
    state.creds.accountSyncCounter = 0;
    await saveCreds();
    log(`--resync: reset accountSyncCounter from ${previous} to 0 locally. The server may or may not push a fresh sync — this is a best-effort nudge, not a guarantee.`);
  } else {
    log('--resync: accountSyncCounter is already 0 (this session looks fresh already).');
  }
}

/**
 * Opens a single connection attempt and waits for it to either become ready
 * or close. Never throws for closes that are a normal part of the pairing/
 * reconnect flow — the caller decides what to do with the result.
 */
function connectOnce(authDir, opts) {
  return new Promise(async (resolve, reject) => {
    const { state, saveCreds } = await useMultiFileAuthState(authDir);

    const sock = makeWASocket({
      auth: state,
      logger: baileysLogger,
      syncFullHistory: !!opts.syncFullHistory,
      // Baileys emulates a web browser by default. Getting full chat
      // history events requires also presenting as a desktop client —
      // syncFullHistory alone isn't enough (see
      // https://baileys.wiki/docs/socket/configuration#syncfullhistory).
      // Only switch this when we actually want full history: list-chats
      // and cleanup only need chat/contact metadata and are fine with the
      // default (lighter) web signature.
      ...(opts.syncFullHistory ? { browser: Browsers.ubuntu('Desktop') } : {}),
      markOnlineOnConnect: false, // don't flip your presence to "online" just for a script run
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        log('Scan this QR code with WhatsApp on your phone: Linked Devices -> Link a Device');
        qrcodeTerminal.generate(qr, { small: true });
      }

      if (connection === 'open') {
        resolve({ status: 'open', sock });
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        resolve({ status: 'close', statusCode, error: lastDisconnect?.error });
      }
    });
  });
}

/**
 * Opens a connection to WhatsApp as a linked device.
 * Reuses saved credentials in authDir after the first successful login,
 * so you only scan the QR code once.
 *
 * WhatsApp's own protocol closes the connection at least once during a
 * normal pairing flow (status 515 "restartRequired") and can also close it
 * for ordinary transient reasons (timeouts, server-side resets). Those are
 * expected — this function reconnects automatically for anything except a
 * genuine logout, giving up only after several attempts.
 *
 * When opts.syncFullHistory is true, the socket also presents as a desktop
 * client (Browsers.ubuntu('Desktop')) instead of Baileys' default web
 * signature — WhatsApp only pushes full chat history events to desktop-
 * style clients, so syncFullHistory alone has no effect without this.
 *
 * @param {string} authDir
 * @param {{ syncFullHistory?: boolean, resync?: boolean }} opts
 * @returns {Promise<import('@whiskeysockets/baileys').WASocket>}
 */
export async function connect(authDir, opts = {}) {
  if (opts.resync) {
    await resetAccountSyncCounter(authDir);
  }

  for (let attempt = 1; attempt <= MAX_RECONNECT_ATTEMPTS; attempt++) {
    const result = await connectOnce(authDir, opts);

    if (result.status === 'open') {
      log('Connected to WhatsApp.');
      return result.sock;
    }

    if (result.statusCode === DisconnectReason.loggedOut) {
      throw new Error(
        'Session logged out from the phone. Delete the auth_info folder and run "npm run login" again.'
      );
    }

    const reason = result.statusCode ?? result.error?.message ?? 'unknown';
    if (attempt < MAX_RECONNECT_ATTEMPTS) {
      log(`Connection closed (${reason}) — this can be a normal part of pairing/reconnecting. Retrying (${attempt}/${MAX_RECONNECT_ATTEMPTS})...`);
      await new Promise((r) => setTimeout(r, RECONNECT_DELAY_MS));
    } else {
      throw new Error(`Could not establish a stable connection after ${MAX_RECONNECT_ATTEMPTS} attempts (last close reason: ${reason}).`);
    }
  }
}

export { DisconnectReason };
