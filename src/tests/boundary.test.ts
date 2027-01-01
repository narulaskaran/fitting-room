import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { ask } from '../server/agent.js';
import { sameSite } from '../server/origin.js';

const scratch = (t: TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), 'boundary-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('a model process gets its login and nothing about the installation', async (t) => {
  const dir = scratch(t);
  const bin = join(dir, 'codex');
  writeFileSync(bin, `#!${process.execPath}
const fs = require('fs'), a = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify({ args: a, env: Object.keys(process.env) }));
fs.writeFileSync(a[a.indexOf('-o') + 1], JSON.stringify({ name: 'Plain Tee' }));\n`);
  chmodSync(bin, 0o700);
  const before = { ...process.env };
  t.after(() => {
    process.env = before;
  });
  Object.assign(process.env, {
    FITTING_ROOM_AI: 'codex', FITTING_ROOM_CODEX: bin, FITTING_ROOM_DATA: dir, SAMPLE_WEBHOOK_SECRET: 'x', CLAUDE_CODE_SESSION_ID: 'x',
    CODEX_THREAD_ID: 'x', CODEX_HOME: dir, OPENAI_API_KEY: 'x', https_proxy: 'http://proxy.example.com',
  });
  assert.equal((await ask('A page'))?.name, 'Plain Tee');
  const { args, env } = JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')) as { args: string[]; env: string[] };
  for (const name of ['PATH', 'CODEX_HOME', 'OPENAI_API_KEY', 'https_proxy']) assert.ok(env.includes(name), name);
  for (const name of env) assert.doesNotMatch(name, /^FITTING_ROOM|SECRET|SESSION|THREAD/);
  for (const flag of ['--ignore-user-config', 'features.shell_tool=false', 'features.unified_exec=false', 'web_search="disabled"']) assert.ok(args.includes(flag), flag);
});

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
  const port = await new Promise<number>((done) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address() as AddressInfo;
      probe.close(() => done(free));
    });
  });
  const child = spawn(process.execPath, [resolve('dist/server/serve.js')], {
    env: { PATH: process.env.PATH, HOME: dir, PORT: String(port), FITTING_ROOM_DATA: dir, FITTING_ROOM_AI: 'off', FITTING_ROOM_NOTES: '0' }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => child.kill());
  await new Promise<void>((done, failed) => {
    child.stdout.once('data', () => done());
    child.once('exit', () => failed(new Error('The studio did not start')));
  });
  const put = (headers: Record<string, string>) =>
    new Promise<number>((done, failed) => {
      const req = http.request({ port, host: '127.0.0.1', method: 'PUT', path: '/api/store/looks/1', headers: { 'X-Studio': '1', ...headers } }, (res) => {
        res.resume();
        done(res.statusCode!);
      });
      req.on('error', failed);
      req.end(JSON.stringify({ data: { id: 1, name: 'Sample' }, updated: 1 }));
    });
  assert.equal(await put({ Origin: 'https://shop.example.com' }), 403);
  assert.equal(await put({ 'Sec-Fetch-Site': 'cross-site' }), 403);
  assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/api/store/looks`, { headers: { 'X-Studio': '1' } })).json(), []);
  assert.equal(await put({ Origin: `http://127.0.0.1:${port}` }), 200);
  assert.equal(await put({}), 200);
});
