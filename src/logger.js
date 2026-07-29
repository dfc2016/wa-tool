import pino from 'pino';

// Baileys is chatty by default; keep its internal logger quiet
// and use plain console.log for our own tool output.
export const baileysLogger = pino({ level: 'silent' });

export function log(...args) {
  console.log(new Date().toISOString(), '-', ...args);
}
