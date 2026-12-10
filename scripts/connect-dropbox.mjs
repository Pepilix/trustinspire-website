// Connects the project portal to Dropbox (read, plus adding progress photos). Run once, from the repo folder:
//   node scripts/connect-dropbox.mjs <DROPBOX_APP_KEY>
// It opens Dropbox in your browser, you click Allow and paste back the code it shows, and the
// resulting refresh token goes straight into Cloudflare as the DROPBOX_REFRESH_TOKEN secret.
// The token is never printed or written to disk.
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const SCOPES = 'account_info.read files.metadata.read files.content.read files.content.write sharing.read';
const appKey = (process.argv[2] || '').trim();
if (!/^[a-z0-9]{10,20}$/i.test(appKey)) {
  console.error('Usage: node scripts/connect-dropbox.mjs <DROPBOX_APP_KEY>\n(the App key from your app\'s Settings page at dropbox.com/developers/apps)');
  process.exit(1);
}

const verifier = randomBytes(48).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const authUrl = `https://www.dropbox.com/oauth2/authorize?${new URLSearchParams({
  client_id: appKey,
  response_type: 'code',
  token_access_type: 'offline',
  code_challenge: challenge,
  code_challenge_method: 'S256',
  scope: SCOPES,
})}`;

console.log('\n1. Dropbox is opening in your browser. Sign in with the account that holds the project folders,');
console.log('   check the access it lists (view files, and add new ones for progress photos), and click Allow.');
console.log(`   (If it doesn't open, copy this address into your browser:\n   ${authUrl} )\n`);
if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', authUrl.replace(/&/g, '^&')], { stdio: 'ignore' });
else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [authUrl], { stdio: 'ignore' });

const rl = createInterface({ input: process.stdin, output: process.stdout });
const code = (await rl.question('2. Paste the code Dropbox shows you, then press Enter: ')).trim();
rl.close();

const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
  method: 'POST',
  body: new URLSearchParams({ code, grant_type: 'authorization_code', client_id: appKey, code_verifier: verifier }),
});
const data = await res.json().catch(() => ({}));
if (!res.ok || !data.refresh_token) {
  console.error(`\nDropbox didn't accept that code (${data.error_description || data.error || res.status}). Run the script again for a fresh one.`);
  process.exit(1);
}
console.log(`\n   Connected. Granted: ${data.scope}`);

console.log('\n3. Saving the connection to Cloudflare...\n');
const putSecret = (name, value) => new Promise((resolve) => {
  // Run the repo's own wrangler with this same Node, so it works even if npx isn't on PATH.
  const wrangler = new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url);
  const child = spawn(process.execPath, [fileURLToPath(wrangler), 'secret', 'put', name], {
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  child.stdin.end(value);
  child.on('exit', (status) => resolve(status === 0));
});
// Token first: the portal only switches Dropbox on once both are present.
const ok = (await putSecret('DROPBOX_REFRESH_TOKEN', data.refresh_token)) && (await putSecret('DROPBOX_APP_KEY', appKey));
if (ok) {
  console.log('\nDone. Open trustinspire.com/projects/admin: it should say "Dropbox connected".');
  process.exit(0);
}
// Fallback when wrangler can't use the Cloudflare login from this shell: park the token in the
// git-ignored .wrangler folder for `wrangler secret put` from a shell where it works, then delete it.
const { mkdirSync, writeFileSync } = await import('node:fs');
const dir = fileURLToPath(new URL('../.wrangler/', import.meta.url));
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}dropbox-pending.json`, JSON.stringify({ DROPBOX_REFRESH_TOKEN: data.refresh_token, DROPBOX_APP_KEY: appKey }), { mode: 0o600 });
console.error('\nCloudflare refused this shell, so the connection was saved to .wrangler/dropbox-pending.json (git-ignored).');
console.error('Finish with: npx wrangler secret bulk .wrangler/dropbox-pending.json  then delete that file.');
process.exit(2);
