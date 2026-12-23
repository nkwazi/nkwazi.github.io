// Makes the one-time link for the first site admin: npm run first-admin -- "Name" [--local]
// Everyone after that is invited from the People page.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';

const args = process.argv.slice(2);
const local = args.includes('--local');
const name = args.find((a) => !a.startsWith('--'));
if (!name) { console.error('Usage: npm run first-admin -- "Name" [--local]'); process.exit(1); }

const token = randomBytes(32).toString('base64url');
const hash = createHash('sha256').update(token).digest('base64url');
const id = randomBytes(32).toString('base64url');
const now = Date.now();
const sql = `INSERT INTO users VALUES ('${id}', '${name.replace(/'/g, "''")}', 1, ${now});
INSERT INTO invites VALUES ('${hash}', '${id}', ${now + 48 * 3600_000});`;
execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', local ? '--local' : '--remote', '--yes', '--command', sql], { stdio: ['ignore', 'ignore', 'inherit'] });
console.log(`Open this within 48 hours to create your passkey:\n${local ? 'http://localhost:8787' : 'https://tools.nkwazi.io'}/invite#${token}`);
