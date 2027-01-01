import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { ask } from '../server/agent.js';
import { sameSite } from '../server/origin.js';
import { scratch, startStudio } from './studio.js';

// A stand-in CLI that records how it was started.
const standIn = (dir: string, answer: string): string => {
  const bin = join(dir, 'cli');
  writeFileSync(bin, `#!${process.execPath}
const fs = require('fs'), a = process.argv.slice(2), out = a.indexOf('-o');
fs.writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify({ args: a, env: process.env }));
${answer}\n`);
  chmodSync(bin, 0o700);
  return bin;
};
const seenBy = (dir: string) => JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')) as { args: string[]; env: Record<string, string> };

// Credentials and settings a server may well hold, none of which either CLI needs.
const unrelated = [
  'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AZURE_CLIENT_SECRET', 'AZURE_OPENAI_API_KEY', 'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS', 'OPENAI_API_KEY', 'OPENAI_ADMIN_KEY', 'ANTHROPIC_ADMIN_KEY', 'CLAUDE_CODE_USE_BEDROCK', 'GITHUB_TOKEN', 'DATABASE_URL',
  'SAMPLE_WEBHOOK_SECRET', 'FITTING_ROOM_DATA', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'XDG_RUNTIME_DIR',
];
const logins = {
  codex: ['CODEX_HOME', 'CODEX_API_KEY'],
  claude: ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'],
};
const basics = ['PATH', 'HOME', 'https_proxy'];

for (const [cli, other] of [['codex', 'claude'], ['claude', 'codex']] as const) {
  test(`${cli} receives its own login and no other variable`, async (t) => {
    const dir = scratch(t);
    const reply = JSON.stringify({ name: 'Plain Tee' });
    const bin = standIn(dir, cli === 'codex' ? `fs.writeFileSync(a[out + 1], ${JSON.stringify(reply)});` : `console.log(JSON.stringify({ structured_output: ${reply} }));`);
    const before = { ...process.env };
    t.after(() => {
      process.env = before;
    });
    for (const name of [...unrelated, ...logins.codex, ...logins.claude, ...basics.slice(2)]) process.env[name] = 'value of ' + name;
    Object.assign(process.env, { FITTING_ROOM_AI: cli, ['FITTING_ROOM_' + cli.toUpperCase()]: bin });
    assert.equal((await ask('A page'))?.name, 'Plain Tee');
    const { args, env } = seenBy(dir);
    for (const name of logins[cli]) assert.equal(env[name], 'value of ' + name);
    for (const name of basics) assert.ok(env[name], name);
    for (const name of [...unrelated, ...logins[other]]) assert.equal(env[name], undefined, name);
    // Nothing unexpected either, including variables nobody thought to list above.
    const known = new Set([
      ...logins[cli], ...basics, 'USER', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
      'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'all_proxy', 'no_proxy', '__CF_USER_TEXT_ENCODING',
    ]);
    assert.deepEqual(Object.keys(env).filter((name) => !known.has(name)), []);
    if (cli === 'claude') return assert.equal(args[args.indexOf('--tools') + 1], '');
    for (const flag of ['--ignore-user-config', 'features.shell_tool=false', 'features.unified_exec=false', 'features.view_image=false', 'agents.enabled=false', 'web_search="disabled"']) assert.ok(args.includes(flag), flag);
  });
}

test('only the studio itself counts as the same site', () => {
  const host = 'localhost:8764';
  assert.ok(sameSite({ host }));
  assert.ok(sameSite({ host, origin: 'http://localhost:8764', 'sec-fetch-site': 'same-origin' }));
  for (const headers of [
    { host, origin: 'https://shop.example.com' }, { host, origin: 'http://localhost:9000' }, { host, origin: 'null' }, { host, 'sec-fetch-site': 'cross-site' },
    { host, origin: 'http://localhost:8764', 'sec-fetch-site': 'same-site' },
  ]) assert.equal(sameSite(headers), false, JSON.stringify(headers));
});

test('the running studio refuses writes from other websites', async (t) => {
  const dir = scratch(t);
  const { port, send } = await startStudio(t, dir);
  const put = async (headers: Record<string, string>) =>
    (await send('PUT', '/api/store/looks/1', { 'X-Studio': '1', ...headers }, JSON.stringify({ data: { id: 1, name: 'Sample' }, updated: 1 }))).status;
  assert.equal(await put({ Origin: 'https://shop.example.com' }), 403);
  assert.equal(await put({ 'Sec-Fetch-Site': 'cross-site' }), 403);
  assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/api/store/looks`, { headers: { 'X-Studio': '1' } })).json(), []);
  assert.equal(await put({ Origin: `http://127.0.0.1:${port}` }), 200);
  assert.equal(await put({}), 200);
});
