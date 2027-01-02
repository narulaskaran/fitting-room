// The setup skill must describe the studio that is actually here. Every value is made up.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { operations } from '../server/service/operations.js';
import { access, scratch, startStudio } from './studio.js';

const skill = 'skills/fitting-room-setup/SKILL.md';

const anchors = (file: string): string[] =>
  [...readFileSync(file, 'utf8').matchAll(/^#+ (.+)$/gm)].map(([, title]) => title.toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s/g, '-'));

test('the skill and setup guide link to things that exist', () => {
  for (const file of [skill, 'docs/setup.md']) {
    const text = readFileSync(file, 'utf8');
    for (const [, target] of text.matchAll(/\]\(([^)]+)\)/g)) {
      const [path, anchor] = target.split('#');
      const linked = resolve(dirname(file), path);
      assert.ok(existsSync(linked), `${file}: ${target}`);
      if (anchor) assert.ok(anchors(linked).includes(anchor), `${file}: ${target}`);
    }
    for (const [, script] of text.matchAll(/dist\/server\/([\w-]+)\.js/g)) assert.ok(existsSync(`src/server/${script}.ts`), `${file}: ${script}`);
  }
  assert.match(readFileSync(skill, 'utf8'), /^---\nname: fitting-room-setup\ndescription: .+\n---\n/);
  assert.match(readFileSync('README.md', 'utf8'), /skills\/fitting-room-setup\/SKILL\.md/);
});

test('the skill names only tools that exist', () => {
  const named = [...readFileSync(skill, 'utf8').matchAll(/`((?:get|search|create|update|list)_[a-z_]+)`/g)].map(([, name]) => name);
  assert.ok(named.length > 3);
  for (const name of named) assert.ok(operations.some((o) => o.name === name), name);
});

// A list started before older records arrive would look complete when it is not.
test('the skill finds an existing studio and brings in its records before anything starts a list', () => {
  const text = readFileSync(skill, 'utf8');
  const at = (phrase: string) => {
    const found = text.indexOf(phrase);
    assert.ok(found >= 0, phrase);
    return found;
  };
  const order = ['does **not** mean there is no studio', 'docker compose up -d --build', 'each browser and at each address', 'run `agent-access.js on`', '`search_items` first'].map(at);
  assert.deepEqual(order, order.toSorted((a, b) => a - b));
});

// The first release's promise, from adding in one client to a conflict in another.
test('a piece added over HTTP can be liked over MCP, bought once, and not undone by a stale edit', async (t) => {
  const dir = scratch(t);
  const { send } = await startStudio(t, dir);
  assert.equal(access(dir, 'on').status, 0);
  const json = { 'Content-Type': 'application/json' };
  const api = (method: string, path: string, body: object, headers: Record<string, string>) =>
    send(method, '/api/v1' + path, { ...json, 'X-Client-Id': 'agent-a', ...headers }, JSON.stringify(body));
  const tool = async (name: string, args: object) =>
    (await send('POST', '/mcp', json, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }))).json.result.structuredContent;

  const { id } = (await api('POST', '/items', { name: 'Plain Tee', brand: 'Sample Co', wanted: true }, { 'Idempotency-Key': 'add' })).json;
  assert.equal((await tool('update_item', { id, liked: true, client_id: 'agent-b', request_id: 'like', expected_revision: 1 })).revision, 2);
  // The reply to this one is taken as lost, and it is sent again over the other transport.
  await api('PATCH', '/items/' + id, { owned: true, wanted: false }, { 'Idempotency-Key': 'buy', 'If-Match': '"2"' });
  const again = await tool('update_item', { id, owned: true, wanted: false, client_id: 'agent-a', request_id: 'buy', expected_revision: 2 });
  assert.deepEqual([again.replayed, again.revision], [true, 3]);

  const stale = await api('PATCH', '/items/' + id, { wanted: true }, { 'Idempotency-Key': 'late', 'If-Match': '"2"' });
  assert.equal(stale.json.error.code, 'revision_conflict');
  const all = await tool('search_items', {});
  assert.deepEqual(all.items.map((i: any) => [i.name, i.liked, i.owned, i.wanted]), [['Plain Tee', true, true, false]]);
  const item = await tool('get_item', { id });
  assert.equal(item.activity.filter((a: any) => a.fields.owned).length, 1);
});
