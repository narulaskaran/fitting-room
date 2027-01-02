// Runs a listing's own inline scripts and returns its structured data. It has no
// network, no studio data and no credentials. Only the supplied document loads.
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const QUEUE = '/queue';
const LIMIT = 8_000_000;
const DEADLINE = 15_000;
// Selects that choose something other than which variant this is.
const UNRELATED = /qty|quantity|country|region|currency|language|locale|sort|ship|store/i;

class Refused extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const exactly = (name) => new RegExp('^\\s*' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'i');

async function render({ html, url, options }) {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', timeout: 5000 });
  try {
    const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    let first = true;
    // Everything after the supplied document is refused: scripts, frames, images and later navigation.
    await context.route('**/*', (route) => {
      if (!first || !route.request().isNavigationRequest()) return route.abort();
      first = false;
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    const chosen = [];
    for (const [name, value] of Object.entries(options)) {
      const control = page.getByRole('combobox', { name: exactly(name) });
      if ((await control.count()) !== 1) throw new Refused('option_mismatch');
      const labels = await control.locator('option').allInnerTexts();
      const matches = labels.flatMap((label, index) => (same(label, value) ? [index] : []));
      if (matches.length !== 1) throw new Refused('option_mismatch');
      await control.selectOption({ index: matches[0] }).catch(() => {
        throw new Refused('option_mismatch');
      });
      await control.evaluate((el) => el.setAttribute('data-chosen', ''));
      chosen.push([control, value]);
    }
    // A choice nobody made would leave the page showing its own default.
    const open = await page.locator('select:not([data-chosen])').evaluateAll((all) =>
      all.filter((el) => el.options.length > 1 && el.offsetParent !== null).map((el) =>
        [el.getAttribute('aria-label'), ...[...(el.labels ?? [])].map((l) => l.firstChild?.textContent), el.name, el.id].filter(Boolean).join(' ')));
    if (open.some((name) => !UNRELATED.test(name))) throw new Refused('option_required');

    const read = async () => {
      for (const [control, value] of chosen) {
        if (!same(await control.locator('option:checked').innerText(), value)) throw new Refused('option_mismatch');
      }
      if (page.url().split('#')[0] !== url.split('#')[0]) throw new Refused('unsupported');
      return page.locator('script[type="application/ld+json"]').allTextContents();
    };
    // Wait for the offer to stop changing.
    let before = await read();
    for (let i = 0; i < 8; i++) {
      await wait(500);
      const after = await read();
      if (JSON.stringify(before) === JSON.stringify(after)) {
        if (!after.length) throw new Refused('no_structured_data');
        return after.map((s) => '<script type="application/ld+json">' + JSON.stringify(JSON.parse(s)).replaceAll('<', '\\u003c') + '</script>').join('');
      }
      before = after;
    }
    throw new Refused('unsupported');
  } finally {
    await browser.close();
  }
}

async function reply(file, result) {
  let text = JSON.stringify(result);
  if (Buffer.byteLength(text) > LIMIT) text = JSON.stringify({ reason: 'unsupported' });
  await writeFile(file + '.tmp', text, { mode: 0o600, flag: 'wx' });
  await rename(file + '.tmp', file + '.out');
}

for (;;) {
  for (const name of await readdir(QUEUE)) {
    const file = `${QUEUE}/${name}`;
    // Anything left behind by a studio that stopped midway.
    const age = Date.now() - ((await stat(file).catch(() => null))?.mtimeMs ?? Date.now());
    if (age > 120_000) await rm(file, { force: true, recursive: true });
    if (!/^[a-f0-9]{32}\.job$/.test(name) || age > 120_000) continue;
    try {
      const job = JSON.parse(await readFile(file, 'utf8'));
      // Taken before it runs, so a page that takes the renderer down is not tried again.
      await rm(file);
      // A script that never yields cannot be interrupted, so the whole worker restarts.
      const watchdog = setTimeout(() => void reply(file, { reason: 'timeout' }).finally(() => process.exit(1)), DEADLINE);
      const result = await render(job).then(
        (html) => ({ html }),
        (error) => ({ reason: error instanceof Refused ? error.reason : error.name === 'TimeoutError' ? 'timeout' : 'unsupported' }),
      );
      clearTimeout(watchdog);
      await reply(file, result);
    } catch {
      // The studio stopped waiting and removed the job.
    }
  }
  await wait(100);
}
