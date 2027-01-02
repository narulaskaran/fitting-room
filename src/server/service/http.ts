// How agents reach the shared list: JSON under /api/v1 and MCP Streamable HTTP at /mcp.
// Both only translate. Validation, retries and conflicts live in `execute`.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sameSite } from '../origin.js';
import { agentsAllowed, listStarted, startList } from './access.js';
import type { Call, Core, Row } from './core.js';
import { API_VERSION, available, execute, guidance, type Operation, operations } from './operations.js';
import { nativeFit } from './fit.js';
import { restoreAvatar, share } from './setup.js';
import { check, fromQuery, object, publish, type Schema, ServiceError, text, whole, flag } from './schema.js';
import { limits, markSeen, readiness, studioAlerts } from './watches.js';

const BODY_LIMIT = 256 * 1024;
const PROTOCOLS = ['2025-11-25', '2025-06-18'];
const revision = whole('Revision you last read', 1, 999_999_999_999);

function readJson(req: IncomingMessage): Promise<unknown> {
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] || '')) throw new ServiceError(415, 'json_required', 'Send application/json');
  return new Promise((done, failed) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= BODY_LIMIT) chunks.push(chunk);
      else failed(new ServiceError(413, 'too_large', 'The request is too large'));
    });
    req.on('end', () => {
      try {
        done(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))));
      } catch {
        failed(new ServiceError(400, 'invalid_json', 'The body is not valid JSON'));
      }
    });
    // A client that hangs up midway has not asked for anything.
    req.on('close', () => failed(new ServiceError(400, 'incomplete', 'The request ended early')));
    req.on('error', failed);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(JSON.stringify(body));
}

function problem(error: unknown): { status: number; body: { error: Row } } {
  if (error instanceof ServiceError) {
    return { status: error.status, body: { error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } } };
  }
  // The kind and place only. A message could quote a record.
  console.error('Shared list error:', (error as Error)?.name, (error as Error)?.stack?.match(/^ +at .*/m)?.[0].trim());
  return { status: 500, body: { error: { code: 'internal_error', message: 'Something went wrong. Nothing was saved.' } } };
}

function sendProblem(req: IncomingMessage, res: ServerResponse, error: unknown): void {
  const { status, body } = problem(error);
  // Whatever is left of an unread body is not worth receiving.
  sendJson(res, status, body, req.complete ? {} : { Connection: 'close' });
  req.resume();
}

/** Every agent request passes here first, reads included. */
function admit(core: Core, req: IncomingMessage): void {
  if (!sameSite(req.headers)) throw new ServiceError(403, 'origin_rejected', 'Requests from other websites are not accepted');
  allow(core);
}
function allow(core: Core): void {
  if (!agentsAllowed(core)) throw new ServiceError(403, 'agents_off', 'Agent access is off. The owner can turn it on from the machine that runs the studio.');
}

/** Access may have been switched off while the body was arriving, so look again right before running. */
function run(core: Core, op: Operation, call: Call, args: unknown): Row {
  allow(core);
  return execute(core, op.name, call, args);
}

/** The studio's own pages. They work with agents shut out, and no other website can use them. */
function admitStudio(req: IncomingMessage): void {
  if (req.headers['x-studio'] !== '1' || !sameSite(req.headers)) throw new ServiceError(403, 'origin_rejected', 'Requests from other websites are not accepted');
}
/** What the studio's pages may run. A new command is not offered to them until it is added here. */
const studioOperations = new Set(['search_items', 'get_item', 'create_item', 'update_item', 'list_watches', 'get_watch', 'create_watch', 'update_watch', 'check_watch', 'get_setup_status', 'update_setup', 'get_setup_progress', 'build_avatar_preview', 'apply_setup', 'discard_setup']);

const shareBody: Schema = object({ id: text('Draft', 80, { minLength: 1 }), revision: whole('Revision', 1, Number.MAX_SAFE_INTEGER), face: flag('Show face detail too') }, ['id', 'revision']);

/** Only a first piece starts the list, and only together with it: a refused one leaves nothing behind. */
function runStudio(core: Core, op: Operation, call: Call, args: unknown, older: () => string[]): Row {
  if (op.name === 'create_item') {
    return core.transaction(() => {
      startList(core, older);
      return execute(core, op.name, call, args);
    });
  }
  if (!listStarted(core)) throw new ServiceError(409, 'not_started', 'The shared list has not been started');
  return execute(core, op.name, call, args);
}

/** Whether there is a list yet, and what would have to be reviewed first. */
export function studioStart(core: Core, req: IncomingMessage, res: ServerResponse, older: () => string[]): void {
  try {
    admitStudio(req);
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      throw new ServiceError(405, 'method_not_allowed', 'Use GET');
    }
    const started = listStarted(core);
    sendJson(res, 200, { started, older: started ? [] : older() });
    req.resume();
  } catch (error) {
    sendProblem(req, res, error);
  }
}

const newsQuery: Schema = object({ watch_id: text('Watch', 80, { minLength: 1 }), before: whole('Older than this sequence', 1, Number.MAX_SAFE_INTEGER) });
const seenBody: Schema = object({ sequence: whole('Last sequence shown', 0, Number.MAX_SAFE_INTEGER) }, ['sequence']);

/** What the website shows beside the watches: whether they run, and the alerts. Only for the studio's own pages. */
export async function watchingRoute(core: Core, req: IncomingMessage, res: ServerResponse, enabled: boolean): Promise<void> {
  try {
    admitStudio(req);
    const url = new URL(req.url!, 'http://localhost');
    const seen = url.pathname === '/api/studio/watching/seen';
    if (!seen && url.pathname !== '/api/studio/watching') throw new ServiceError(404, 'unknown_route', 'No such operation');
    const method = seen ? 'POST' : 'GET';
    if (req.method !== method) {
      res.setHeader('Allow', method);
      throw new ServiceError(405, 'method_not_allowed', 'Use ' + method);
    }
    if (seen) {
      const { sequence } = check(await readJson(req), seenBody, 'input') as { sequence: number };
      if (!listStarted(core)) throw new ServiceError(409, 'not_started', 'The shared list has not been started');
      markSeen(core, sequence);
      return sendJson(res, 200, { ok: true });
    }
    const query = check(fromQuery(url.searchParams, newsQuery), newsQuery, 'input') as { watch_id?: string; before?: number };
    sendJson(res, 200, listStarted(core)
      ? { started: true, checks: readiness(core, enabled), interval: limits.interval, ...studioAlerts(core, query.before ?? null, query.watch_id ?? null) }
      : { started: false });
    req.resume();
  } catch (error) {
    sendProblem(req, res, error);
  }
}

/** A local probe, so it answers with agent access off. Counts only, never a record. */
export function healthRoute(core: Core, req: IncomingMessage, res: ServerResponse, enabled: boolean): void {
  try {
    if (!sameSite(req.headers)) throw new ServiceError(403, 'origin_rejected', 'Requests from other websites are not accepted');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      throw new ServiceError(405, 'method_not_allowed', 'Use GET');
    }
    const state = readiness(core, enabled);
    sendJson(res, state.status === 'ok' || state.status === 'idle' ? 200 : 503, state);
    req.resume();
  } catch (error) {
    sendProblem(req, res, error);
  }
}

function label(value: unknown, name: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > max || !/^[\x21-\x7e]+$/.test(value)) {
    throw new ServiceError(400, 'invalid_input', `${name}: use 1 to ${max} plain characters without spaces`, { field: name });
  }
  return value;
}

// ---------- HTTP ----------

const routes = operations.map((op) => ({ op, pattern: new RegExp('^' + op.path.replace('{id}', '([\\w-]{1,80})') + '$') }));

/** With `older`, this answers the studio's own pages instead of agents. */
export async function apiRoute(core: Core, req: IncomingMessage, res: ServerResponse, older?: () => string[]): Promise<void> {
  const studio = Boolean(older);
  try {
    if (studio) admitStudio(req);
    else admit(core, req);
    const url = new URL(req.url!, 'http://localhost');
    const path = url.pathname.replace(studio ? /^\/api\/studio/ : /^\/api\/v1/, '');
    // Sharing a preview and putting an avatar back are the owner's alone, so agents have no route to them.
    if (studio && (path === '/setup/share' || path === '/setup/restore')) {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        throw new ServiceError(405, 'method_not_allowed', 'Use POST');
      }
      const body = await readJson(req);
      if (!nativeFit(core)) throw new ServiceError(409, 'review_required', 'Move sizing into the studio first');
      if (path === '/setup/restore') {
        restoreAvatar(core);
        return sendJson(res, 200, { ok: true });
      }
      const { id: draft, revision: at, face } = check(body, shareBody, 'input') as { id: string; revision: number; face?: boolean };
      return sendJson(res, 200, { token: share(core, draft, at, face) });
    }
    const offered = studio ? routes.filter((r) => studioOperations.has(r.op.name)) : routes;
    const found = !studio && path === '/openapi.json' ? [] : offered.filter((r) => r.pattern.test(path));
    const methods = !studio && path === '/openapi.json' ? ['GET'] : found.map((r) => r.op.method);
    if (!methods.length) throw new ServiceError(404, 'unknown_route', 'No such operation');
    if (!methods.some((m) => m === req.method)) {
      res.setHeader('Allow', methods.join(', '));
      throw new ServiceError(405, 'method_not_allowed', 'Use ' + methods.join(' or '));
    }
    if (!found.length) return sendJson(res, 200, openapi(available(core)));
    const { op, pattern } = found.find((r) => r.op.method === req.method)!;
    if (op.method !== 'GET' && url.search) throw new ServiceError(400, 'invalid_input', 'Put arguments in the body, not the address');
    const body = op.method === 'GET' ? fromQuery(url.searchParams, op.input) : await readJson(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ServiceError(400, 'invalid_input', 'input: expected an object');
    const id = path.match(pattern)![1];
    if (id && Object.hasOwn(body, 'id')) throw new ServiceError(400, 'invalid_input', 'id: belongs in the address', { field: 'id' });
    // Agents name themselves. The studio's name is fixed, so its changes are never mistaken for theirs.
    const client = studio ? 'studio' : (label(req.headers['x-client-id'], 'X-Client-Id', 80) ?? '');
    const call: Call = { client, source: studio ? 'studio' : 'http', requestId: label(req.headers['idempotency-key'], 'Idempotency-Key', 200) };
    const match = req.headers['if-match'];
    if (match !== undefined) {
      const number = match.match(/^"([1-9]\d{0,11})"$/);
      if (!op.revision || !number) throw new ServiceError(400, 'invalid_input', op.revision ? 'If-Match: send the quoted revision from the ETag' : 'If-Match: only edits take a revision', { field: 'If-Match' });
      call.expectedRevision = Number(number[1]);
    }
    const args = id ? { ...body, id } : body;
    const result = older ? runStudio(core, op, call, args, older) : run(core, op, call, args);
    if (op.name === 'render_avatar') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Revision': String(result.revision), 'X-View': String(result.view) });
      res.end(Buffer.from(result.image as string, 'base64'));
      return;
    }
    sendJson(res, op.method === 'POST' && !result.replayed ? 201 : 200, result, {
      // A replayed receipt names an old revision, so it is not the current tag.
      ...(typeof result.revision === 'number' && !result.replayed ? { ETag: `"${result.revision}"` } : {}),
      ...(result.replayed ? { 'Idempotency-Replayed': 'true' } : {}),
    });
  } catch (error) {
    sendProblem(req, res, error);
  }
}

export function openapi(offered: readonly Operation[] = operations): Row {
  const paths: Record<string, Row> = {};
  const header = (name: string, description: string, required: boolean) => ({ name, in: 'header', required, description, schema: { type: 'string' } });
  const error = { description: 'Error with a stable code', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
  for (const op of offered) {
    const { id, ...fields } = op.input.properties || {};
    const required = op.input.required?.filter((k) => k !== 'id');
    const json = { 'application/json': { schema: { type: 'object', properties: Object.fromEntries(op.returns.map((k) => [k, {}])) } } };
    const result = { description: 'Result', content: op.name === 'render_avatar' ? { 'image/png': { schema: { type: 'string', format: 'binary' } } } : json };
    (paths['/api/v1' + op.path] ??= {})[op.method.toLowerCase()] = {
      operationId: op.name, summary: op.title, description: op.description,
      parameters: [
        ...(id ? [{ name: 'id', in: 'path', required: true, description: id.description, schema: publish(id) }] : []),
        ...(op.method === 'GET'
          ? Object.entries(fields).map(([name, s]) => ({
            name, in: 'query', required: Boolean(required?.includes(name)), description: s.description, ...(s.type === 'object' ? { content: { 'application/json': { schema: publish(s) } } } : { schema: publish(s) }),
          }))
          : []),
        header('X-Client-Id', 'Your stable client identifier. Use the same one over MCP.', Boolean(op.write)),
        ...(op.write ? [header('Idempotency-Key', 'Fresh random key for this change. Reuse it only to retry the identical change.', true)] : []),
        ...(op.revision ? [header('If-Match', 'Quoted revision you last read, such as "3"', true)] : []),
      ],
      ...(op.method === 'GET' ? {} : { requestBody: { required: true, content: { 'application/json': { schema: publish({ ...op.input, properties: fields, required }) } } } }),
      responses: { 200: result, ...(op.method === 'POST' ? { 201: { ...result, description: 'Created' } } : {}), default: error },
    };
  }
  const details = { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' }, details: { type: 'object' } } };
  return {
    openapi: '3.1.0', info: { title: 'Fitting Room', version: API_VERSION, description: guidance }, paths,
    components: { schemas: { Error: { type: 'object', required: ['error'], properties: { error: details } } } },
  };
}

// ---------- MCP ----------

/** Transport details that HTTP carries in headers. */
function extras(op: Operation): Record<string, Schema> {
  return {
    client_id: { type: 'string', description: 'Your stable client identifier. Use the same one over HTTP.', maxLength: 80 },
    ...(op.write ? { request_id: { type: 'string', description: 'Fresh random key for this change. Reuse it only to retry the identical change.', maxLength: 200 } } : {}),
    ...(op.revision ? { expected_revision: revision } : {}),
  };
}

const tool = (op: Operation): Row => {
  const added = extras(op);
  return {
    name: op.name, title: op.title, description: op.description,
    inputSchema: publish({ ...op.input, properties: { ...op.input.properties, ...added }, required: [...(op.input.required || []), ...(op.write ? Object.keys(added) : [])] }),
    annotations: { readOnlyHint: !op.write, destructiveHint: Boolean(op.revision), idempotentHint: true, openWorldHint: false },
  };
};

function callTool(core: Core, op: Operation, given: unknown): Row {
  try {
    if (typeof given !== 'object' || !given || Array.isArray(given)) throw new ServiceError(400, 'invalid_input', 'arguments: expected an object');
    const own = extras(op);
    const args: Row = { ...given };
    const sent: Row = {};
    for (const key of Object.keys(own)) {
      if (args[key] !== undefined) sent[key] = args[key];
      delete args[key];
    }
    const call: Call = { client: label(sent.client_id, 'client_id', 80) ?? '', source: 'mcp', requestId: label(sent.request_id, 'request_id', 200) };
    if (sent.expected_revision !== undefined) call.expectedRevision = check(sent.expected_revision, revision, 'expected_revision') as number;
    const result = run(core, op, call, args);
    if (op.name === 'render_avatar') {
      return { content: [{ type: 'image', mimeType: 'image/png', data: result.image }], structuredContent: { view: result.view, revision: result.revision } };
    }
    return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
  } catch (error) {
    const { body } = problem(error);
    return { isError: true, content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body };
  }
}

export async function mcpRoute(core: Core, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const answer = (id: unknown, body: Row, status = 200) => sendJson(res, status, { jsonrpc: '2.0', id, ...body });
  const refuse = (id: unknown, code: number, message: string, status = 200) => answer(id, { error: { code, message } }, status);
  try {
    admit(core, req);
    // No sessions and no server-sent stream, so POST is all there is.
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      throw new ServiceError(405, 'method_not_allowed', 'Use POST');
    }
    const version = req.headers['mcp-protocol-version'];
    if (version !== undefined && !PROTOCOLS.includes(String(version))) throw new ServiceError(400, 'unsupported_protocol', 'Supported MCP versions: ' + PROTOCOLS.join(', '));
    let message: Row;
    try {
      message = (await readJson(req)) as Row;
    } catch (error) {
      if (error instanceof ServiceError && error.code === 'invalid_json') return refuse(null, -32700, 'Parse error', 400);
      throw error;
    }
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') return refuse(null, -32600, 'Invalid request', 400);
    const { id, method } = message;
    // Notifications and replies get no answer and never run anything.
    if (id === undefined || (method === undefined && ('result' in message || 'error' in message))) {
      res.writeHead(202).end();
      return;
    }
    if ((typeof id !== 'string' && typeof id !== 'number') || typeof method !== 'string') return refuse(null, -32600, 'Invalid request', 400);
    const params = (message.params ?? {}) as Row;
    if (typeof params !== 'object' || Array.isArray(params)) return refuse(id, -32602, 'Invalid params');
    switch (method) {
      case 'initialize':
        return answer(id, {
          result: {
            protocolVersion: PROTOCOLS.includes(params.protocolVersion as string) ? params.protocolVersion : PROTOCOLS[0],
            capabilities: { tools: {} }, serverInfo: { name: 'fitting-room', title: 'Fitting Room', version: API_VERSION }, instructions: guidance,
          },
        });
      case 'ping':
        return answer(id, { result: {} });
      case 'tools/list':
        return answer(id, { result: { tools: available(core).map(tool) } });
      case 'tools/call': {
        const op = operations.find((o) => o.name === params.name);
        return op ? answer(id, { result: callTool(core, op, params.arguments ?? {}) }) : refuse(id, -32602, 'Unknown tool');
      }
      default:
        return refuse(id, -32601, 'Method not found');
    }
  } catch (error) {
    sendProblem(req, res, error);
  }
}
