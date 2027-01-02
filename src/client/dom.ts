import { escapeHtml } from '../shared/html.js';
import type { Confidence } from '../shared/types.js';

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

export const maybeById = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
  document.getElementById(id) as T | null;

export const icons = {
  hanger: 'M9 6a3 3 0 1 1 4.2 2.75Q12 9.2 12 11L2 17a1.3 1.3 0 0 0 .7 2.4h18.6A1.3 1.3 0 0 0 22 17l-10-6',
  ruler: 'M3 15 15 3l6 6L9 21zM6 12l2 2m1-5 3 3m0-6 2 2',
  bookmark: 'M6 3h12v18l-6-4-6 4z',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  compare: 'M9 4H4v16h5zm6 0h5v16h-5z',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  expand: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  spin: 'M7 16C-2 13 2 7 12 7s14 6 4 9H10m4-4-4 4 4 4',
  cube: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5m-9 5v10',
  focus: 'M3 8V4h4m10 0h4v4M3 16v4h4m10 0h4v-4M7 18c0-4 10-4 10 0M15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  reset: 'M4 10a8 8 0 1 1 1 7M4 4v6h6',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
  tee: 'M8 3 2 6l2 6 3-1v10h10V11l3 1 2-6-6-3a4 4 0 0 1-8 0z',
  pants: 'M6 3h12l2 18h-6l-2-12-2 12H4zM6 6h12',
  shoe: 'M3 10q1 2 5 1l3-4 4 5 6 3v4H3zM3 16h18m-7-5-2 2m5 0-1 1',
  close: 'M6 6l12 12M18 6 6 18',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  bell: 'M6 17h12l-2-3V9a4 4 0 0 0-8 0v5zM10 20h4',
  bag: 'M5 8h14l-1 13H6zM9 8V6a3 3 0 0 1 6 0v2',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1m2 4a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
} as const;

export type IconName = keyof typeof icons;

export const icon = (id: IconName): string =>
  `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[id]}"/></svg>`;

export const thumb = (id: number): string =>
  `<span class="thumb" style="--pos:${((id % 4) * 100) / 3}% ${Math.floor(id / 4) * 50}%"></span>`;

export const optionsHtml = (arr: readonly string[], selected: string): string =>
  arr.map((n) => `<option ${selected === n ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('');

export const CONF_TEXT: Record<Confidence, string> = {
  high: 'High confidence',
  medium: 'Medium confidence',
  low: 'Rough estimate',
};

export const proxyUrl = (u: string): string => '/api/image?u=' + encodeURIComponent(u);

export const formatPrice = (p?: { price?: string | null; currency?: string | null } | null): string =>
  p?.price ? (!p.currency || p.currency === 'USD' ? '$' : p.currency + ' ') + p.price : '';

export const hostOf = (u: string): string => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return u;
  }
};

export const compactCanvas = (canvas: HTMLCanvasElement, w: number, h: number): string => {
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  out.getContext('2d')!.drawImage(canvas, 0, 0, w, h);
  return out.toDataURL('image/jpeg', 0.9);
};

export const modal = (): HTMLDialogElement => byId<HTMLDialogElement>('modal');
export const modalBody = (): HTMLElement => byId('contents');

/** Call before waiting. The result says whether the person is still where they were. */
export function staying(): () => boolean {
  const open = modal().open;
  const shown = modalBody().firstChild;
  return () => (open ? modal().open && (shown ? shown.isConnected : !modalBody().firstChild) : !modal().open);
}

export function popup(title: string, html = ''): void {
  byId('title').textContent = title;
  modalBody().innerHTML = html;
  const dlg = modal();
  dlg.showModal();
  dlg.scrollTop = 0;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(message: string): void {
  clearTimeout(toastTimer);
  const dlg = modal();
  const el = byId('toast');
  (dlg.open ? dlg : document.body).append(el);
  el.textContent = message;
  el.hidden = false;
  toastTimer = setTimeout(() => (el.hidden = true), 3100);
}

export function progress(title: string, sub?: string): (text: string) => void {
  popup(title, `${sub ? `<p>${escapeHtml(sub)}</p>` : ''}<ol id="steps" class="steps"></ol>`);
  return (text: string) => {
    const steps = maybeById('steps');
    if (!steps) return;
    steps.querySelector('li:last-child')?.classList.add('done');
    steps.insertAdjacentHTML('beforeend', `<li>${escapeHtml(text)}</li>`);
  };
}

export async function readLines<T = Record<string, unknown>>(
  res: Response,
  each: (line: T) => void,
): Promise<void> {
  if (!res.body) return;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const l of lines) if (l.trim()) each(JSON.parse(l) as T);
  }
  if (buf.trim()) each(JSON.parse(buf) as T);
}
