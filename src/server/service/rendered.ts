// Hands one public listing to the offline renderer through a shared folder and
// reads back its structured data. The renderer is not trusted: its reply is
// bounded, and matched as strictly as a page fetched directly.
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { type Target, UnknownOffer } from './offers.js';

const LIMIT = 8_000_000;
const reasons = ['no_structured_data', 'option_mismatch', 'option_required', 'unsupported', 'timeout'] as const;

/** One page at a time: there is one renderer, and a job's time starts when it is its turn. */
let turn: Promise<unknown> = Promise.resolve();

export function rendered(queue: string, html: string, url: string, target: Target, timeout = 20_000): Promise<string> {
  const mine = turn.then(() => render(queue, html, url, target, timeout));
  turn = mine.catch(() => {});
  return mine;
}

async function render(queue: string, html: string, url: string, target: Target, timeout: number): Promise<string> {
  const path = join(queue, randomBytes(16).toString('hex') + '.job');
  try {
    await writeFile(path + '.new', JSON.stringify({ html, url, options: target.options }), { mode: 0o600, flag: 'wx' });
    await rename(path + '.new', path);
    for (const end = Date.now() + timeout; Date.now() < end; ) {
      await wait(100);
      const file = await open(path + '.out', constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw new UnknownOffer('unsupported');
      });
      if (!file) continue;
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > LIMIT) throw new UnknownOffer('unsupported');
        return read(await file.readFile('utf8'));
      } finally {
        await file.close();
      }
    }
    throw new UnknownOffer('timeout');
  } catch (error) {
    // A queue that cannot be written is the studio's trouble, not the store's.
    if (!(error instanceof UnknownOffer)) console.error('Renderer queue failed:', (error as NodeJS.ErrnoException).code ?? (error as Error).name);
    throw error instanceof UnknownOffer ? error : new UnknownOffer('unsupported');
  } finally {
    await Promise.all(['', '.new', '.tmp', '.out'].map((s) => rm(path + s, { force: true }).catch(() => {})));
  }
}

function read(text: string): string {
  let reply: { html?: unknown; reason?: unknown; choices?: unknown };
  try {
    reply = JSON.parse(text) ?? {};
  } catch {
    throw new UnknownOffer('unsupported');
  }
  if (typeof reply.html === 'string') return reply.html;
  throw new UnknownOffer(reasons.find((r) => r === reply.reason) ?? 'unsupported');
}
