// Just enough of the DevTools protocol to drive the studio in a headless Chromium.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { scratch } from './studio.js';

export async function openBrowser(t: TestContext, binary: string) {
  const profile = scratch(t);
  const flags = ['--headless', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--use-gl=swiftshader', '--enable-unsafe-swiftshader'];
  if (process.env.FITTING_ROOM_CHROMIUM_NO_SANDBOX === '1') flags.push('--no-sandbox');
  const child = spawn(binary, [...flags, 'about:blank'], { stdio: 'ignore' });
  const gone = new Promise<void>((done) => child.once('exit', () => done()));
  t.after(async () => {
    child.kill();
    await gone;
  });
  let target: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(100);
    try {
      const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
      const pages = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
      target = pages.find((p) => p.type === 'page');
    } catch {
      // not listening yet
    }
  }
  if (!target) throw new Error('Chromium did not start');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, failed) => {
    socket.onopen = done;
    socket.onerror = failed;
  });
  t.after(() => socket.close());
  let last = 0;
  const waiting = new Map<number, (reply: any) => void>();
  const errors: string[] = [];
  const send = (method: string, params: object = {}): Promise<any> =>
    new Promise((done) => {
      waiting.set(++last, done);
      socket.send(JSON.stringify({ id: last, method, params }));
    });
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id) waiting.get(message.id)?.(message);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description);
    if (message.method === 'Page.javascriptDialogOpening') void send('Page.handleJavaScriptDialog', { accept: true });
  };
  await send('Runtime.enable');
  await send('Page.enable');

  const js = async <T = any>(expression: string): Promise<T> => {
    const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception.description);
    return result.result.value as T;
  };
  const until = async (expression: string) => {
    for (let i = 0; i < 100; i++) {
      if (await js(expression).catch(() => false)) return;
      await sleep(100);
    }
    throw new Error('Timed out waiting for ' + expression + '\n' + (await js('document.querySelector("#contents")?.innerText')));
  };
  const q = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
  return {
    js,
    until,
    errors,
    go: (url: string) => send('Page.navigate', { url }),
    see: (text: string) => until(`${q('#modal')}.innerText.includes(${JSON.stringify(text)})`),
    has: (selector: string) => until(`!!${q(selector)}`),
    click: async (selector: string) => {
      await until(`!!${q(selector)}`);
      await js(`${q(selector)}.click()`);
    },
    type: async (selector: string, value: string) => {
      await until(`!!${q(selector)}`);
      await js(`(()=>{const e=${q(selector)};e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    },
  };
}
