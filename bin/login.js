import fs from 'fs-extra';
import { connect } from '../src/session.js';
import { log } from '../src/logger.js';

const config = await fs.readJson(new URL('../config.json', import.meta.url));

const sock = await connect(config.authDir, { syncFullHistory: true });
log('Login successful. Credentials saved to', config.authDir);
log('You can now run "npm run backup" or "npm run cleanup".');
await sock.end();
process.exit(0);
