// Starts the real server on a free port with an empty private folder.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { TestContext } from 'node:test';

export interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: any;
}

export function scratch(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'studio-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export async function startStudio(t: TestContext, dir: string, data = true, extra: Record<string, string> = {}) {
  const port = await new Promise<number>((done) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address() as AddressInfo;
      probe.close(() => done(free));
    });
  });
  const env = { PATH: process.env.PATH, HOME: dir, PORT: String(port), FITTING_ROOM_AI: 'off', FITTING_ROOM_NOTES: '0', ...extra, ...(data ? { FITTING_ROOM_DATA: dir } : {}) };
  let log = '';
  const child = spawn(process.execPath, [resolve('dist/server/serve.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const gone = new Promise<void>((done) => child.once('exit', () => done()));
  const stop = async () => {
    child.kill();
    await gone;
  };
  t.after(stop);
  child.stderr.on('data', (chunk) => (log += chunk));
  await new Promise<void>((done, failed) => {
    child.stdout.on('data', (chunk) => {
      log += chunk;
      done();
    });
    child.once('exit', () => failed(new Error('The studio did not start: ' + log)));
  });
  // Node's fetch refuses to set Host and Origin, so this speaks plain HTTP.
  const send = (method: string, path: string, headers: Record<string, string> = {}, body?: string | Buffer): Promise<Reply> =>
    new Promise((done, failed) => {
      const req = http.request({ port, host: '127.0.0.1', method, path, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          done({ status: res.statusCode!, headers: res.headers, text, json: text && /json/.test(res.headers['content-type'] || '') ? JSON.parse(text) : undefined });
        });
      });
      req.on('error', failed);
      req.end(body);
    });
  return { port, send, stop, log: () => log };
}

/** The command a person runs next to the studio. */
export function access(dir: string, action: string | string[] = [], from: From = {}) {
  return command('agent-access.js', dir, [action].flat(), from);
}

/** The command that chooses where notifications go. */
export function webhook(dir: string, action: string[], from: From = {}) {
  return command('webhook.js', dir, action, from);
}

/** The command that moves sizing into the database after a review. */
export function fitReview(dir: string, action: string | string[], from: From = {}) {
  return command('fit-review.js', dir, [action].flat(), from);
}

/** The command that reviews older records. */
export function review(dir: string, action: string | string[], from: From = {}) {
  return command('list-review.js', dir, [action].flat(), from);
}

interface From {
  env?: Record<string, string>;
  cwd?: string;
  input?: string;
}

function command(script: string, dir: string, args: string[], from: From) {
  const env = { PATH: process.env.PATH, HOME: dir, FITTING_ROOM_DATA: dir, ...from.env };
  const { status, stdout, stderr } = spawnSync(process.execPath, [resolve('dist/server', script), ...args], { env, cwd: from.cwd, input: from.input, encoding: 'utf8' });
  return { status, text: stdout + stderr };
}
