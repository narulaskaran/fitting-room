// Agents reaching the shared list over HTTP and MCP, against the real server. Every value is made up.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { access, type Reply, scratch, startStudio } from './studio.js';

let keys = 0;
const json = { 'Content-Type': 'application/json' };

async function lab(t: TestContext) {
  const dir = scratch(t);
  const studio = await startStudio(t, dir);
  assert.equal(access(dir, 'on').status, 0);
  const clients = (send: typeof studio.send) => ({
    api: (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> =>
      // An empty header value leaves that header out.
      send(method, '/api/v1' + path, Object.fromEntries(Object.entries(method === 'GET' ? headers : { ...json, 'X-Client-Id': 'agent-a', 'Idempotency-Key': 'http-' + ++keys, ...headers }).filter(([, v]) => v)), body === undefined ? undefined : JSON.stringify(body)),
    rpc: async (method: string, params: unknown = {}) => (await send('POST', '/mcp', json, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }))).json,
    tool: async (name: string, args: object = {}) => {
      const reply = await send('POST', '/mcp', json, JSON.stringify({ jsonrpc: '2.0', id: 'call', method: 'tools/call', params: { name, arguments: args } }));
      assert.equal(reply.status, 200);
      const { result } = reply.json;
      assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
      return { failed: Boolean(result.isError), ...result.structuredContent };
    },
  });
  return { dir, studio, ...clients(studio.send), clients };
}

test('agents are shut out until the person lets them in, and again afterwards', async (t) => {
  const dir = scratch(t);
  const { send } = await startStudio(t, dir);
  const db = new DatabaseSync(join(dir, 'studio.db'));
  t.after(() => db.close());
  const tables = () => db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name LIKE 'svc_%'").get()!.n;
  const initialize = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  const closed = async () => {
    for (const reply of [
      await send('GET', '/api/v1/items'), await send('GET', '/api/v1/openapi.json'), await send('POST', '/api/v1/items', { ...json, 'X-Studio': '1' }, '{"name":"Plain Tee"}'), await send('POST', '/mcp', json, initialize),
    ]) assert.deepEqual([reply.status, reply.json.error.code], [403, 'agents_off']);
  };
  await closed();
  assert.match(access(dir).text, /is off\. No shared list/);
  assert.equal(access(dir, 'off').status, 0);
  assert.equal(tables(), 0, 'looking and refusing create nothing');
  // The running studio follows without a restart.
  assert.match(access(dir, 'on').text, /is on/);
  assert.deepEqual((await send('GET', '/api/v1/items')).json, { items: [], next_cursor: null });
  assert.equal((await send('POST', '/api/v1/items', { ...json, 'X-Client-Id': 'a', 'Idempotency-Key': 'k' }, '{"name":"Plain Tee"}')).status, 201);
  assert.match(access(dir, 'off').text, /is off\. The shared list has been started/);
  await closed();
  assert.equal(access(dir, 'on').status, 0);
  assert.equal((await send('GET', '/api/v1/items')).json.items.length, 1, 'records survive being switched off');
  // No address can change the setting.
  for (const path of ['/api/v1/agents', '/api/studio/agents', '/api/store/agents/on']) assert.equal((await send('PUT', path, { ...json, 'X-Studio': '1' }, '{}')).status >= 400, true, path);
});

test('the demo has no agent addresses and the command refuses it', async (t) => {
  const dir = scratch(t);
  const { send } = await startStudio(t, dir, false);
  for (const [method, path] of [['GET', '/api/v1/items'], ['GET', '/api/v1/openapi.json'], ['POST', '/mcp']]) assert.equal((await send(method, path)).status, 404, path);
  assert.equal((await send('GET', '/')).status, 200);
  assert.equal(access(dir, 'on').status, 1);
  assert.equal(existsSync(join(dir, 'studio.db')), false);
});

test('a studio with older clothing records is not started empty', async (t) => {
  const dir = scratch(t);
  const { stop } = await startStudio(t, dir);
  await stop();
  const attempt = () => access(dir, 'on');
  for (const file of ['fit.json', 'notes-profile.json', 'notes/list.md']) {
    mkdirSync(join(dir, 'notes'), { recursive: true });
    writeFileSync(join(dir, file), '{}');
    const { status, text } = attempt();
    assert.equal(status, 1, file);
    assert.match(text, /Review them first/);
    rmSync(join(dir, file));
  }
  assert.match(access(dir).text, /is off\. No shared list/);
  assert.equal(access(dir, 'maybe').status, 1);
  assert.equal(attempt().status, 0);
});

test('saved try-ons and fit checks alone need a review, and deleted ones do not', async (t) => {
  for (const collection of ['tryons', 'fitchecks']) {
    const dir = scratch(t);
    const { send } = await startStudio(t, dir);
    const save = async (data: unknown, updated: number) =>
      assert.equal((await send('PUT', `/api/store/${collection}/1`, { ...json, 'X-Studio': '1' }, JSON.stringify({ data, updated }))).status, 200);
    await save([2, 'Sample Co', 'Plain Tee', 'M', 'liked'], 1);
    const refused = access(dir, 'on');
    assert.equal(refused.status, 1, collection);
    assert.match(refused.text, /Review them first/);
    await save([], 2);
    assert.equal(access(dir, 'on').status, 0, collection);
  }
});

test('a relative notes folder means the same to the command as to the studio', async (t) => {
  const dir = scratch(t);
  const { stop } = await startStudio(t, dir);
  await stop();
  mkdirSync(join(dir, 'elsewhere'));
  writeFileSync(join(dir, 'elsewhere', 'list.md'), 'Plain Tee');
  // Relative to the app's root, while the command itself is run from another folder,
  // deep enough that the same steps up cannot land in the same place by accident.
  const cwd = join(dir, ...Array<string>(24).fill('deeper'));
  mkdirSync(cwd, { recursive: true });
  const env = { FITTING_ROOM_NOTES_DIR: relative(resolve('.'), join(dir, 'elsewhere')) };
  assert.match(access(dir, ['on'], { env, cwd }).text, /records \(notes\)/);
});

test('an item can be added, found, edited and archived over HTTP', async (t) => {
  const { api } = await lab(t);
  const made = await api('POST', '/items', { name: 'Plain Tee', brand: 'Sample Co', wanted: true, options: { Color: 'Blue' } });
  assert.deepEqual([made.status, made.headers.etag, made.json.revision], [201, '"1"', 1]);
  const { id } = made.json;
  const found = await api('GET', '/items?q=sample%20co&wanted=true&limit=5&options=' + encodeURIComponent('{"color":"blue"}'));
  assert.deepEqual(found.json.items.map((i: { id: string }) => i.id), [id]);
  assert.equal(found.headers['cache-control'], 'no-store');
  assert.equal(found.headers['access-control-allow-origin'], undefined);
  const edit = await api('PATCH', '/items/' + id, { owned: true, wanted: false }, { 'If-Match': '"1"' });
  assert.deepEqual([edit.status, edit.headers.etag], [200, '"2"']);
  const read = await api('GET', '/items/' + id);
  assert.deepEqual([read.headers.etag, read.json.owned, read.json.wanted, read.json.activity[0].source], ['"2"', true, false, 'http']);
  assert.equal((await api('PATCH', '/items/' + id, { archived: true }, { 'If-Match': '"2"' })).status, 200);
  assert.equal((await api('GET', '/items')).json.items.length, 0);
});

test('both transports answer the same bad input with the same error', async (t) => {
  const { api, tool } = await lab(t);
  const { id } = (await api('POST', '/items', { name: 'Plain Tee' })).json;
  const as = { client_id: 'agent-a', request_id: 'fresh' };
  const cases: Array<[number, string, Promise<Reply>, Promise<any>]> = [
    [400, 'invalid_input', api('POST', '/items', { name: 'Tee', size: 'M' }), tool('create_item', { ...as, name: 'Tee', size: 'M' })],
    [400, 'invalid_input', api('POST', '/items', { name: 'Tee', options: { Color: 'a', ' color ': 'b' } }), tool('create_item', { ...as, name: 'Tee', options: { Color: 'a', ' color ': 'b' } })],
    [400, 'invalid_input', api('GET', '/items?url=bad'), tool('search_items', { url: 'bad' })],
    [400, 'invalid_input', api('GET', '/items?limit=101'), tool('search_items', { limit: 101 })],
    [400, 'invalid_input', api('GET', '/items?surprise=1'), tool('search_items', { surprise: '1' })],
    [400, 'client_required', api('POST', '/items', { name: 'Tee' }, { 'X-Client-Id': '' }), tool('create_item', { request_id: 'r', name: 'Tee' })],
    [400, 'request_key_required', api('POST', '/items', { name: 'Tee' }, { 'Idempotency-Key': '' }), tool('create_item', { client_id: 'agent-a', name: 'Tee' })],
    [409, 'possible_duplicate', api('POST', '/items', { name: 'plain tee' }), tool('create_item', { ...as, name: 'plain tee' })],
    [428, 'revision_required', api('PATCH', '/items/' + id, { liked: true }), tool('update_item', { ...as, id, liked: true })],
    [412, 'revision_conflict', api('PATCH', '/items/' + id, { liked: true }, { 'If-Match': '"7"' }), tool('update_item', { ...as, id, liked: true, expected_revision: 7 })],
    [400, 'invalid_input', api('PATCH', '/items/' + id, { liked: true }, { 'If-Match': '"0"' }), tool('update_item', { ...as, id, liked: true, expected_revision: 0 })],
    [400, 'invalid_input', api('POST', '/items', { name: 'Tee' }, { 'If-Match': '"1"' }), tool('create_item', { ...as, name: 'Tee', expected_revision: 1 })],
    [404, 'not_found', api('GET', '/items/item_missing'), tool('get_item', { id: 'item_missing' })],
  ];
  for (const [status, code, http, mcp] of cases) {
    const [a, b] = await Promise.all([http, mcp]);
    assert.deepEqual([a.status, a.json.error.code, b.failed, b.error.code], [status, code, true, code], code);
  }
  assert.equal((await api('GET', '/items/' + id)).json.revision, 1, 'nothing was changed');
  assert.equal((await api('GET', '/items')).json.items.length, 1);
});

test('a lost HTTP reply is retried over MCP after another edit and a restart', async (t) => {
  const { dir, api, studio, clients } = await lab(t);
  const { id } = (await api('POST', '/items', { name: 'Plain Tee', url: 'https://shop.example.com/tee?variant=1' }, { 'Idempotency-Key': 'add' })).json;
  const liked = (await api('PATCH', '/items/' + id, { liked: true }, { 'If-Match': '"1"', 'Idempotency-Key': 'like' })).json;
  assert.deepEqual(liked, { id, revision: 2, replayed: false });
  assert.equal((await api('PATCH', '/items/' + id, { wanted: true }, { 'If-Match': '"2"', 'X-Client-Id': 'agent-b', 'Idempotency-Key': 'like' })).json.revision, 3, 'keys belong to one client');
  await studio.stop();
  const next = clients((await startStudio(t, dir)).send);
  const again = await next.tool('update_item', { client_id: 'agent-a', request_id: 'like', expected_revision: 1, id, liked: true });
  assert.deepEqual(again, { failed: false, id, revision: 2, replayed: true });
  assert.equal((await next.tool('create_item', { client_id: 'agent-a', request_id: 'add', name: 'Plain Tee', url: 'https://shop.example.com/tee?variant=1' })).replayed, true);
  // And back: first over MCP, then over HTTP.
  const second = await next.tool('create_item', { client_id: 'agent-a', request_id: 'two', name: 'Other Tee' });
  const replay = await next.api('POST', '/items', { name: 'Other Tee' }, { 'Idempotency-Key': 'two' });
  assert.deepEqual([replay.status, replay.json.id, replay.headers['idempotency-replayed'], replay.headers.etag], [200, second.id, 'true', undefined]);
  const reused = await next.api('POST', '/items', { name: 'Third Tee' }, { 'Idempotency-Key': 'two' });
  assert.deepEqual([reused.status, reused.json.error.code], [409, 'key_reused']);
  const now = (await next.api('GET', '/items/' + id)).json;
  assert.deepEqual([now.revision, now.liked, now.wanted], [3, true, true], 'both edits stand');
});

test('other websites and unknown hosts are refused, for reads too', async (t) => {
  const { studio, api } = await lab(t);
  const { port, send } = studio;
  const own = `http://127.0.0.1:${port}`;
  const ping = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
  const all = async (headers: Record<string, string>) => [
    (await send('GET', '/api/v1/items', headers)).status, (await send('GET', '/api/v1/openapi.json', headers)).status,
    (await send('POST', '/api/v1/items', { ...json, 'X-Client-Id': 'a', 'Idempotency-Key': 'site-' + ++keys, ...headers }, `{"name":"Tee ${keys}"}`)).status, (await send('POST', '/mcp', { ...json, ...headers }, ping)).status,
  ];
  const foreign: Array<Record<string, string>> = [{ Origin: 'https://shop.example.com' }, { Origin: 'null' }, { Origin: `http://localhost:${port}` }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { Host: 'shop.example.com' }, { Host: 'shop.example.com', Origin: 'http://shop.example.com' }];
  for (const headers of foreign) {
    assert.deepEqual(await all(headers), [403, 403, 403, 403], JSON.stringify(headers));
  }
  assert.equal((await api('GET', '/items')).json.items.length, 0);
  const preflight = await send('OPTIONS', '/api/v1/items', { Origin: 'https://shop.example.com', 'Access-Control-Request-Method': 'POST' });
  assert.deepEqual([preflight.status, preflight.headers['access-control-allow-origin']], [403, undefined]);
  assert.deepEqual(await all({ Origin: own }), [200, 200, 201, 200]);
  assert.deepEqual(await all({}), [200, 200, 201, 200]);
});

test('malformed requests get a clear answer and leave nothing behind', async (t) => {
  const { studio, api } = await lab(t);
  const { send } = studio;
  const as = { 'X-Client-Id': 'agent-a', 'Idempotency-Key': 'odd' };
  const post = async (headers: Record<string, string>, body: string | Buffer, path = '/api/v1/items') => {
    const reply = await send('POST', path, { ...as, ...headers }, body);
    return [reply.status, reply.json.error.code];
  };
  assert.deepEqual(await post({ 'Content-Type': 'text/plain' }, '{"name":"x"}'), [415, 'json_required']);
  assert.deepEqual(await post(json, '{"name":'), [400, 'invalid_json']);
  assert.deepEqual(await post(json, ''), [400, 'invalid_json']);
  assert.deepEqual(await post(json, Buffer.from([0x22, 0xff, 0x22])), [400, 'invalid_json']);
  assert.deepEqual(await post(json, '[]'), [400, 'invalid_input']);
  assert.deepEqual(await post(json, '{"name":"x","id":"item_1"}'), [400, 'invalid_input']);
  assert.deepEqual(await post(json, '{"name":"x","__proto__":{}}'), [400, 'invalid_input']);
  assert.deepEqual(await post(json, '{"name":"x"}', '/api/v1/items?name=y'), [400, 'invalid_input']);
  assert.deepEqual(await post({ ...json, 'X-Client-Id': 'two words' }, '{"name":"x"}'), [400, 'invalid_input']);
  assert.deepEqual(await post(json, `{"name":"x","note":"${'a'.repeat(300_000)}"}`), [413, 'too_large']);
  assert.equal((await api('GET', '/items?q=a&q=b')).status, 400);
  assert.equal((await api('GET', '/nowhere')).status, 404);
  const wrong = await api('DELETE', '/items');
  assert.deepEqual([wrong.status, wrong.headers.allow], [405, 'GET, POST']);
  assert.equal((await api('GET', '/items')).json.items.length, 0);
  assert.equal((await api('POST', '/items', { name: 'x' }, { 'Idempotency-Key': 'odd' })).status, 201, 'the key was never used up');
  assert.doesNotMatch(studio.log(), /error/i);
});

test('MCP follows the protocol without sessions', async (t) => {
  const { studio, rpc, tool, api } = await lab(t);
  const { send } = studio;
  const hello = async (protocolVersion: string) => (await rpc('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'sample', version: '1' } })).result;
  const { instructions, capabilities, protocolVersion } = await hello('2025-11-25');
  assert.deepEqual([protocolVersion, capabilities], ['2025-11-25', { tools: {} }]);
  assert.match(instructions, /Search before adding/);
  assert.equal((await hello('2025-06-18')).protocolVersion, '2025-06-18');
  assert.equal((await hello('1999-01-01')).protocolVersion, '2025-11-25');
  const raw = (body: unknown, headers = {}) => send('POST', '/mcp', { ...json, ...headers }, JSON.stringify(body));
  const note = await raw({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.deepEqual([note.status, note.text], [202, '']);
  // Without an id nobody could learn the outcome, so it must not run.
  assert.equal((await raw({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'create_item', arguments: { client_id: 'a', request_id: 'k', name: 'Tee' } } })).status, 202);
  assert.equal((await api('GET', '/items')).json.items.length, 0);
  assert.equal((await raw([{ jsonrpc: '2.0', id: 1, method: 'ping' }])).json.error.code, -32600);
  assert.equal((await raw({ jsonrpc: '2.0', id: null, method: 'ping' })).json.error.code, -32600);
  assert.equal((await raw({ jsonrpc: '2.0', id: 1, method: 'ping', params: [] })).json.error.code, -32602);
  assert.equal((await send('POST', '/mcp', json, '{')).json.error.code, -32700);
  assert.equal((await rpc('resources/list')).error.code, -32601);
  assert.equal((await rpc('tools/call', { name: 'drop_tables' })).error.code, -32602);
  assert.equal((await raw({ jsonrpc: '2.0', id: 1, method: 'ping' }, { 'MCP-Protocol-Version': '2024-11-05' })).status, 400);
  const stream = await send('GET', '/mcp', { Accept: 'text/event-stream' });
  assert.deepEqual([stream.status, stream.headers.allow], [405, 'POST']);
  assert.equal((await tool('search_items', { client_id: 'a', request_id: 'k' })).error.code, 'invalid_input', 'reads take no request key');
});

test('the published contracts match what runs', async (t) => {
  const { api, rpc, tool } = await lab(t);
  const names = [
    'get_capabilities', 'search_items', 'get_item', 'create_item', 'update_item',
    'list_watches', 'get_watch', 'create_watch', 'update_watch', 'check_watch', 'list_alerts', 'get_alert',
  ];
  const { tools } = (await rpc('tools/list')).result;
  assert.deepEqual(tools.map((x: { name: string }) => x.name), names);
  const update = tools[4];
  assert.deepEqual(update.inputSchema.required, ['id', 'client_id', 'request_id', 'expected_revision']);
  assert.deepEqual([update.inputSchema.additionalProperties, update.inputSchema.properties.owned.type, update.annotations.readOnlyHint], [false, ['boolean', 'null'], false]);
  assert.deepEqual(tools[1].inputSchema.required, undefined);
  const doc = (await api('GET', '/openapi.json')).json;
  assert.deepEqual(Object.values(doc.paths).flatMap((p) => Object.values(p as object).map((o) => o.operationId)).sort(), [...names].sort());
  const patch = doc.paths['/api/v1/items/{id}'].patch;
  assert.deepEqual(patch.parameters.map((p: { name: string }) => p.name), ['id', 'X-Client-Id', 'Idempotency-Key', 'If-Match']);
  assert.equal('id' in patch.requestBody.content['application/json'].schema.properties, false);
  const over = (await api('GET', '/capabilities')).json;
  const { failed, ...same } = await tool('get_capabilities');
  assert.deepEqual(same, over);
  assert.deepEqual([over.operations, over.features.list, over.features.watches, failed], [names, true, true, false]);
  assert.deepEqual(Object.keys(over).sort(), ['features', 'guidance', 'instance_id', 'limits', 'operations', 'version'], 'no keys or paths');
});

test('the studio keeps its own list while agents stay shut out', async (t) => {
  const dir = scratch(t);
  const { send } = await startStudio(t, dir);
  const own = { 'Content-Type': 'application/json', 'X-Studio': '1' };
  const write = (method: string, path: string, body: unknown, extra: Record<string, string> = {}) =>
    send(method, '/api/studio' + path, { ...own, 'Idempotency-Key': 'studio-' + ++keys, ...extra }, JSON.stringify(body));
  assert.deepEqual((await send('GET', '/api/studio/list', own)).json, { started: false, older: [] });
  assert.equal((await send('GET', '/api/studio/items', own)).json.error.code, 'not_started');
  // Neither another website nor a request without the studio's header gets in.
  for (const headers of [{}, { ...own, Origin: 'https://example.com' }, { ...own, 'Sec-Fetch-Site': 'cross-site' }] as Array<Record<string, string>>) {
    for (const path of ['/api/studio/list', '/api/studio/items']) assert.equal((await send('GET', path, headers)).status, 403, path);
    assert.equal((await send('POST', '/api/studio/list', headers)).status, 403);
  }
  assert.deepEqual((await send('GET', '/api/studio/list', own)).json.started, false);
  assert.equal((await send('POST', '/api/studio/list', own)).status, 405);
  // Only the pages' own commands are offered here.
  for (const path of ['/api/studio/capabilities', '/api/studio/openapi.json']) assert.equal((await send('GET', path, own)).status, 404, path);
  const made = await write('POST', '/items', { name: 'Plain Tee' }, { 'X-Client-Id': 'someone-else' });
  assert.equal(made.status, 201, 'the first piece starts the list');
  assert.equal((await send('GET', '/api/v1/items')).json.error.code, 'agents_off', 'starting a list lets nobody else in');
  const path = '/items/' + made.json.id;
  const read = (await send('GET', '/api/studio' + path, own)).json;
  assert.deepEqual([read.activity[0].client, read.activity[0].source], ['studio', 'studio']);

  // An agent's later change is seen, and the studio's stale edit cannot undo it.
  assert.equal(access(dir, 'on').status, 0);
  const theirs = await send('PATCH', '/api/v1' + path, { 'Content-Type': 'application/json', 'X-Client-Id': 'agent-a', 'Idempotency-Key': 'theirs', 'If-Match': '"1"' }, '{"liked":true}');
  assert.equal(theirs.status, 200);
  const stale = await write('PATCH', path, { wanted: true }, { 'If-Match': '"1"' });
  assert.deepEqual([stale.status, stale.json.error.code], [412, 'revision_conflict']);
  assert.equal((await write('PATCH', path, { wanted: true }, { 'If-Match': '"2"' })).status, 200);
  const after = (await send('GET', '/api/studio' + path, own)).json;
  assert.deepEqual([after.liked, after.wanted], [true, true]);
});

test('a studio with older records cannot start a list from the page, and the demo has none', async (t) => {
  const dir = scratch(t);
  const studio = await startStudio(t, dir);
  const own = { 'Content-Type': 'application/json', 'X-Studio': '1' };
  assert.equal((await studio.send('PUT', '/api/store/tryons/1', own, JSON.stringify({ data: [0, 'Sample Co', 'Plain Tee', 'M', 'liked'], updated: 1 }))).status, 200);
  assert.deepEqual((await studio.send('GET', '/api/studio/list', own)).json, { started: false, older: ['saved try-ons'] });
  const refused = await studio.send('POST', '/api/studio/items', { ...own, 'Idempotency-Key': 'first' }, '{"name":"Idea Coat"}');
  assert.deepEqual([refused.status, refused.json.error.code], [409, 'review_first']);
  assert.deepEqual((await studio.send('GET', '/api/studio/list', own)).json.started, false);

  const demo = await startStudio(t, scratch(t), false);
  for (const path of ['/api/studio/list', '/api/studio/items']) assert.equal((await demo.send('GET', path, own)).status, 404, path);
});

test('a refused first piece starts nothing', async (t) => {
  const dir = scratch(t);
  const { send } = await startStudio(t, dir);
  const own = { 'Content-Type': 'application/json', 'X-Studio': '1' };
  const db = new DatabaseSync(join(dir, 'studio.db'));
  t.after(() => db.close());
  const create = (body: string, key: string) => send('POST', '/api/studio/items', { ...own, 'Idempotency-Key': key }, body);
  for (const [n, body] of ['{}', '{"name":" "}', '{"name":"Plain Tee","url":"ftp://example.com/"}', '{"name":"Plain Tee","price":1}', '{"name":"Plain Tee","options":{"Size":"M","size ":"L"}}'].entries()) {
    assert.equal((await create(body, 'bad-' + n)).status, 400, body);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name LIKE 'svc_%'").get()!.n, 0, body);
    assert.deepEqual((await send('GET', '/api/studio/list', own)).json, { started: false, older: [] });
    assert.equal((await send('GET', '/profile', own)).status, 204);
  }
  // The same process can still start it afterwards.
  assert.equal((await create('{"name":"Plain Tee"}', 'good')).status, 201);
  assert.equal((await send('GET', '/api/studio/items', own)).json.items.length, 1);
});
