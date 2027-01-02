// Guided setup: an agent drafts, only the owner saves. Every value is made up.
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { openBrowser } from './browser.js';
import { access, fitReview, scratch, startStudio } from './studio.js';

const chromium = process.env.FITTING_ROOM_CHROMIUM;
const skip = chromium ? false : 'set FITTING_ROOM_CHROMIUM to run';

async function studio(t: TestContext, options: { renderer?: boolean; broken?: boolean; portrait?: boolean; moved?: boolean } = {}) {
  const dir = scratch(t);
  // Stands in for an avatar of the owner's own: a different file with the same meshes.
  if (options.portrait) copyFileSync('public/mannequin.glb', join(dir, 'portrait.glb'));
  const browser = options.broken ? join(dir, 'no-browser') : options.renderer ? chromium! : undefined;
  const env: Record<string, string> = browser ? { FITTING_ROOM_CHROMIUM: browser } : {};
  const server = await startStudio(t, dir, true, env);
  assert.equal(access(dir, 'on').status, 0);
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    server.send(method, path, { 'Content-Type': 'application/json', ...headers }, body === undefined ? undefined : JSON.stringify(body));
  const request = (prefix: string, who: Record<string, string>) => (method: string, path: string, body?: object, revision?: number) =>
    send(method, prefix + path, body, { ...who, 'Idempotency-Key': 'k' + Math.random().toString(36).slice(2), ...(revision ? { 'If-Match': `"${revision}"` } : {}) });
  const agent = request('/api/v1', { 'X-Client-Id': 'agent-a' });
  const owner = request('/api/studio', { 'X-Studio': '1' });
  assert.equal((await agent('POST', '/items', { name: 'Plain Tee' })).status, 201);
  if (options.moved !== false) {
    assert.equal(fitReview(dir, 'plan').status, 0);
    const plan = JSON.parse(readFileSync(join(dir, 'fit-review.json'), 'utf8'));
    assert.equal(fitReview(dir, ['apply', '-'], { input: JSON.stringify({ ...plan, approved: true }) }).status, 0);
  }
  const setting = async (id: string) => (await send('GET', '/api/store/settings', undefined, { 'X-Studio': '1' })).json.find((r: { id: string }) => r.id === id);
  const progress = async (id: string) => (await owner('GET', '/setup/drafts/' + id)).json;
  const built = async (id: string) => {
    for (let i = 0; i < 600; i++) {
      const now = await progress(id);
      if (!['pending', 'building'].includes(now.status)) return now;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error('The preview never finished');
  };
  return { dir, server, send, agent, owner, setting, progress, built };
}

const height = { height: { value: 180, unit: 'cm', source: 'reported' } };

test('setup waits until sizing has moved', async (t) => {
  const s = await studio(t, { moved: false });
  assert.equal((await s.agent('GET', '/setup')).json.error.code, 'review_required');
  assert.equal((await s.agent('GET', '/capabilities')).json.features.setup, false);
  assert.equal((await s.owner('POST', '/setup/restore', {})).status, 409);
});

test('an agent drafts, and only the owner saves or restores', async (t) => {
  const s = await studio(t, { portrait: true });
  const empty = (await s.agent('GET', '/setup')).json;
  assert.equal(empty.draft, null);
  assert.ok(empty.missing.includes('chest'));
  assert.equal(empty.custom_portrait, true);

  assert.equal((await s.agent('POST', '/setup/drafts', { measurements: { height: { value: 180, unit: 'in', source: 'reported' } } })).status, 400, 'a wrong unit');
  assert.equal((await s.agent('POST', '/setup/drafts', { measurements: { chest: { value: 40, unit: 'in', source: 'estimate' } } })).status, 400);
  assert.equal((await s.agent('POST', '/setup/drafts', { measurements: { chest: { value: 40, unit: 'in', source: 'reported', date: '2029-02-30' } } })).status, 400);
  const started = await s.agent('POST', '/setup/drafts', {
    measurements: { ...height, waist: { value: 30, unit: 'in', source: 'estimate', uncertainty: 2 } }, weight: { value: 70, unit: 'kg' },
  });
  assert.equal(started.status, 201, started.text);
  const id = started.json.id;
  assert.equal((await s.agent('POST', '/setup/drafts', {})).json.error.code, 'draft_state');
  assert.equal((await s.agent('GET', '/setup/drafts/' + id)).json.proposal, undefined, 'entered values are not handed back');

  const changed = await s.agent('PATCH', '/setup/drafts/' + id, { adjustments: { chest: 0.05 }, template: 'mannequin', preference: 'relaxed' }, 1);
  assert.equal(changed.json.revision, 2, changed.text);
  assert.equal((await s.agent('PATCH', '/setup/drafts/' + id, { preference: 'fitted' }, 1)).status, 412);
  assert.equal((await s.agent('POST', `/setup/drafts/${id}/previews`, {}, 2)).json.revision, 3);
  assert.equal((await s.built(id)).status, 'ready');
  assert.equal((await s.agent('POST', `/setup/drafts/${id}/apply`, { selection: 'both' }, 3)).json.error.code, 'approval_required');
  for (const path of ['/setup/share', '/setup/restore']) assert.equal((await s.agent('POST', path, { id, revision: 3 })).status, 404);
  assert.equal((await s.send('POST', '/api/studio/setup/restore', {}, { 'X-Studio': '1', Origin: 'https://other.example.com' })).status, 403);
  assert.equal(await s.setting('measurements'), undefined, 'nothing is saved yet');

  const saved = await s.owner('POST', `/setup/drafts/${id}/apply`, { selection: 'both' }, 3);
  assert.equal(saved.status, 201, saved.text);
  const refs = (await s.setting('measurements')).data;
  assert.equal(Math.round(refs.body.Height * 10) / 10, 70.9);
  assert.equal(refs.body.Waist, undefined, 'an estimate is never saved as a measurement');
  assert.equal(refs.pref, 'relaxed');
  assert.equal(refs.weightLb, 154.3);
  const shape = (await s.setting('bodyShape')).data;
  assert.equal(shape.source, 'manual');
  assert.equal(shape.shape.chest, 1.05);
  assert.equal((await s.owner('GET', '/setup')).json.template, 'mannequin');

  // Restoring puts the avatar back and leaves the measurements alone.
  assert.equal((await s.owner('POST', '/setup/restore', {})).status, 200);
  assert.equal((await s.owner('GET', '/setup')).json.template, 'current');
  assert.equal((await s.setting('bodyShape')).data, null);
  assert.equal((await s.setting('measurements')).data.pref, 'relaxed');
  assert.equal(readFileSync(join(s.dir, 'portrait.glb')).length, readFileSync('public/mannequin.glb').length, 'the file is never touched');
});

test('a failed build says so and changes nothing', async (t) => {
  const s = await studio(t, { broken: true });
  const id = (await s.agent('POST', '/setup/drafts', { measurements: height })).json.id;
  assert.equal((await s.agent('POST', `/setup/drafts/${id}/previews`, {}, 1)).status, 201);
  const failed = await s.built(id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /renderer failed/);
  assert.equal((await s.owner('POST', `/setup/drafts/${id}/apply`, { selection: 'avatar' }, failed.revision)).json.error.code, 'draft_state');
  assert.equal(await s.setting('bodyShape'), undefined);
  assert.equal((await s.agent('POST', `/setup/drafts/${id}/previews`, {}, failed.revision)).status, 201, 'it can be tried again');
});

test('a draft goes stale when sizing changes, and discarding forgets it', async (t) => {
  const s = await studio(t);
  const id = (await s.agent('POST', '/setup/drafts', { measurements: height })).json.id;
  const sizing = (await s.agent('GET', '/sizing')).json;
  assert.equal((await s.agent('PATCH', '/sizing', { tops: 'M' }, sizing.revision)).status, 200);
  assert.equal((await s.progress(id)).stale, true);
  assert.equal((await s.agent('POST', `/setup/drafts/${id}/previews`, {}, 1)).json.error.code, 'draft_state');
  assert.equal((await s.agent('POST', `/setup/drafts/${id}/discard`, {}, 1)).status, 201);
  assert.deepEqual((await s.progress(id)).proposal.measurements, {});
  assert.equal((await s.agent('GET', '/setup')).json.draft, null);
});

test('shared views are the mannequin only, for one revision, until the draft moves on', { skip, timeout: 180_000 }, async (t) => {
  const s = await studio(t, { renderer: true, portrait: true });
  const id = (await s.agent('POST', '/setup/drafts', { measurements: height })).json.id;
  assert.equal((await s.agent('POST', `/setup/drafts/${id}/previews`, {}, 1)).status, 201);
  const ready = await s.built(id);
  assert.equal(ready.status, 'ready', s.server.log());
  const view = (name: string, token: string, revision = ready.revision) => s.agent('POST', `/setup/drafts/${id}/renders`, { view: name, revision, token });
  assert.equal((await view('front', 'guess')).json.error.code, 'consent_required');
  const { token } = (await s.owner('POST', '/setup/share', { id, revision: ready.revision })).json;
  const seen = new Set<string>();
  for (const name of ['front', 'quarter', 'side', 'back']) {
    const reply = await view(name, token);
    assert.equal(reply.status, 200, String(reply.status));
    assert.equal(reply.headers['content-type'], 'image/png');
    assert.ok(reply.text.length > 5000);
    seen.add(reply.text);
  }
  assert.equal(seen.size, 4);
  const rpc = await s.send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'render_avatar', arguments: { client_id: 'agent-a', id, revision: ready.revision, view: 'front', token } } }, { Accept: 'application/json' });
  assert.equal(rpc.json.result.content[0].mimeType, 'image/png');

  assert.equal((await s.agent('PATCH', '/setup/drafts/' + id, { adjustments: { waist: 0.1 } }, ready.revision)).status, 200);
  assert.equal((await view('front', token)).json.error.code, 'consent_required', 'the code ends with the revision');
});

test('the owner compares, saves and restores in the studio', { skip, timeout: 180_000 }, async (t) => {
  const s = await studio(t);
  const id = (await s.agent('POST', '/setup/drafts', { measurements: height, adjustments: { shoulders: 0.08 } })).json.id;
  const page = await openBrowser(t, chromium!);
  await page.go(`http://127.0.0.1:${s.server.port}/#setup`);
  await page.click('#setupbuild');
  await page.until('!!document.querySelector("#setupboth")');
  assert.match(await page.js('document.querySelector("#setup").innerText'), /Height: 180 cm[\s\S]*Shoulders \+8%/);
  await page.click('[data-shape="current"]');
  await page.click('[data-shape="proposed"]');
  // Saving and restoring load the studio afresh, so wait for the new page.
  const reloads = async (selector: string) => {
    await page.js('window.earlier = true');
    await page.click(selector);
    await page.until('!window.earlier && document.querySelector("#setup")?.innerText.includes("No setup draft is open")');
  };
  await reloads('#setupboth');
  assert.equal((await s.progress(id)).status, 'applied');
  assert.equal((await s.setting('bodyShape')).data.shape.shoulders, 1.08);
  await reloads('#setuprestore');
  assert.equal((await s.setting('bodyShape')).data, null);
  await page.click('#setupclose');
  await page.until('!document.querySelector("#setup")');
  assert.deepEqual(page.errors, []);
});

test('face detail needs its own permission, and can be dropped without losing body fit', { skip, timeout: 240_000 }, async (t) => {
  const s = await studio(t, { renderer: true });
  const id = (await s.agent('POST', '/setup/drafts', { likeness: { neckWidth: 0.15, jaw: 0.15, nose: 0.15, headWidth: -0.15 } })).json.id;
  assert.equal((await s.agent('PATCH', '/setup/drafts/' + id, { likeness: { jaw: 0.5 } }, 1)).status, 400);
  const build = async (revision: number) => {
    assert.equal((await s.agent('POST', `/setup/drafts/${id}/previews`, {}, revision)).status, 201);
    const now = await s.built(id);
    assert.equal(now.status, 'ready', s.server.log());
    return now.revision as number;
  };
  const front = async (revision: number, face?: boolean) => {
    const { token } = (await s.owner('POST', '/setup/share', { id, revision, face })).json;
    return (await s.agent('POST', `/setup/drafts/${id}/renders`, { view: 'front', revision, token })).text;
  };
  let revision = await build(1);
  const plain = await front(revision);
  const detailed = await front(revision, true);
  assert.notEqual(plain, detailed);

  const dropped = await s.agent('PATCH', '/setup/drafts/' + id, { likeness: { jaw: null, nose: null, headWidth: null } }, revision);
  assert.equal(dropped.status, 200, dropped.text);
  revision = await build(dropped.json.revision);
  assert.equal(await front(revision), plain, 'the neck stays as it was');
  assert.equal((await s.owner('POST', '/setup/share', { id, revision, face: true })).status, 409);
  assert.equal((await s.owner('POST', `/setup/drafts/${id}/apply`, { selection: 'avatar' }, revision)).status, 201);
  assert.deepEqual((await s.setting('bodyShape')).data.likeness, { neckWidth: 0.15 });
  // The next draft starts from what is in use.
  const next = (await s.agent('POST', '/setup/drafts', {})).json.id;
  assert.deepEqual((await s.progress(next)).proposal.likeness, { neckWidth: 0.15 });
});

test('the owner fits the model from points on a photo that stays in the page', { skip, timeout: 180_000 }, async (t) => {
  const s = await studio(t);
  const id = (await s.agent('POST', '/setup/drafts', {})).json.id;
  const page = await openBrowser(t, chromium!);
  await page.go(`http://127.0.0.1:${s.server.port}/#setup`);
  await page.click('#setupbuild');
  await page.click('#photofit summary');
  // A blank picture stands in for a photo. Only where the points are placed matters.
  await page.js(`(async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1000, height: 1000 });
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'));
    const files = new DataTransfer();
    files.items.add(new File([blob], 'sample.png', { type: 'image/png' }));
    const input = document.querySelector('#setupphoto');
    input.files = files.files;
    input.dispatchEvent(new Event('change'));
  })()`);
  await page.until('!document.querySelector("#setupmarks").hidden');
  const points = [[500, 0], [500, 999], [372, 195], [628, 195], [411, 400], [589, 400], [405, 480], [595, 480], [468, 161], [532, 161], [500, 130], [500, 170]];
  for (const [x, y] of points) {
    await page.js(`(() => { const c = document.querySelector('#setupmarks'), r = c.getBoundingClientRect(); c.dispatchEvent(new MouseEvent('click', { clientX: r.left + ${x} * r.width / c.width, clientY: r.top + ${y} * r.height / c.height })); })()`);
  }
  await page.click('#setupfit');
  await page.until('document.querySelector("#setup")?.innerText.includes("neck width")');
  const proposal = (await s.progress(id)).proposal;
  assert.ok(proposal.likeness.neckWidth > 0.08, JSON.stringify(proposal));
  assert.ok(proposal.adjustments.shoulders > 0.09, JSON.stringify(proposal));
  assert.deepEqual(proposal.measurements, {}, 'a photo never becomes a measurement');
  await page.until('!!document.querySelector("#setupavatar")');
  assert.equal(await page.js('!!document.querySelector("#setupboth")'), false);
  assert.deepEqual(page.errors, []);
});
