// The hand-off to the offline renderer, with a stand-in for the renderer itself.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { structuredSource } from '../server/service/checker.js';
import type { Target } from '../server/service/offers.js';
import { rendered } from '../server/service/rendered.js';
import { group, page, URL_, variant } from './pages.js';
import { scratch } from './studio.js';

const target: Target = { url: URL_, product_id: null, variant_id: null, options: { Color: 'Black', Size: 'M' } };
const good = page(group([variant('11', 'Black', 'M', '75.00')]));

/** Answers each job as it appears. */
function worker(t: TestContext, queue: string, answer: (job: { html: string; url: string; options: object }, out: string) => void) {
  const jobs: object[] = [];
  const timer = setInterval(() => {
    for (const name of readdirSync(queue).filter((n) => n.endsWith('.job'))) {
      const job = JSON.parse(readFileSync(join(queue, name), 'utf8'));
      renameSync(join(queue, name), join(queue, name + '.taken'));
      jobs.push(job);
      answer(job, join(queue, name + '.out'));
    }
  }, 20);
  t.after(() => clearInterval(timer));
  return jobs;
}
const say = (reply: object) => (_: unknown, out: string) => writeFileSync(out, JSON.stringify(reply));
const source = (queue: string | undefined, html: string) =>
  structuredSource(async (url) => ({ url, status: url.endsWith('robots.txt') ? 404 : 200, type: 'text/html', body: Buffer.from(html), retryAfter: undefined }) as never, Date.now, queue);

test('only a page without offer data is rendered, and the reply is matched as usual', async (t) => {
  const queue = scratch(t);
  const jobs = worker(t, queue, say({ html: good }));
  assert.equal((await source(queue, good)(target)).source, undefined);
  assert.equal(jobs.length, 0);
  const shell = '<title>Plain Tee</title><script src="https://www.google.com/recaptcha/api.js"></script>';
  const offer = await source(queue, shell)(target);
  assert.deepEqual([offer.source, offer.price_minor, offer.variant_id], ['rendered', 7500, '11']);
  assert.deepEqual(jobs, [{ html: shell, url: URL_, options: target.options }]);
  // The same rules apply to what comes back: this variant is a different size.
  await assert.rejects(source(queue, shell)({ ...target, options: { Color: 'Black', Size: 'L' } }), { reason: 'variant_not_found' });
  await assert.rejects(source(undefined, shell)(target), { reason: 'no_structured_data' });
});

test('a challenge is reported as blocked and never rendered', async (t) => {
  const queue = scratch(t);
  const jobs = worker(t, queue, say({ html: good }));
  for (const html of ['<title>Just a moment...</title>', '<title>Shop</title><p>Please verify you are a human</p>']) {
    await assert.rejects(source(queue, html)(target), { reason: 'blocked' });
  }
  assert.equal(jobs.length, 0);
});

test('a renderer that refuses, lies about its reply or says nothing leaves the check unknown', async (t) => {
  const queue = scratch(t);
  let next: (job: unknown, out: string) => void = say({ reason: 'option_required' });
  worker(t, queue, (job, out) => next(job, out));
  const run = (timeout = 2000) => rendered(queue, '<p>x</p>', URL_, target, timeout);
  await assert.rejects(run(), { reason: 'option_required' });
  next = say({ reason: 'anything else' });
  await assert.rejects(run(), { reason: 'unsupported' });
  next = (_, out) => writeFileSync(out, 'not json');
  await assert.rejects(run(), { reason: 'unsupported' });
  next = (_, out) => writeFileSync(out, Buffer.alloc(8_000_001, 32));
  await assert.rejects(run(), { reason: 'unsupported' });
  next = (_, out) => symlinkSync('/etc/hostname', out);
  await assert.rejects(run(), { reason: 'unsupported' });
  next = () => {};
  await assert.rejects(run(200), { reason: 'timeout' });
  assert.deepEqual(readdirSync(queue).filter((n) => !n.endsWith('.taken')), []);
  await assert.rejects(rendered(join(queue, 'missing'), '', URL_, target, 200), { reason: 'unsupported' });
});
