import { byId } from './dom.js';
import { refs } from './storage.js';
import { frame, previewWeight } from './viewer.js';

export function initWeightPreview(): void {
  const toggle = byId('weight');
  const panel = byId('weightPanel');
  const unit = byId<HTMLSelectElement>('weightUnit');
  const base = byId<HTMLInputElement>('weightBase');
  const target = byId<HTMLInputElement>('weightTarget');
  const range = byId<HTMLInputElement>('weightRange');
  const reset = byId<HTMLButtonElement>('weightReset');
  const before = byId<HTMLButtonElement>('weightBefore');
  const delta = byId('weightDelta');
  let showCurrent = false;
  for (const button of panel.querySelectorAll<HTMLButtonElement>('[data-weight-view]')) {
    button.onclick = () => frame(button.dataset.weightView as 'full' | 'face' | 'profile');
  }
  const factor = () => unit.value === 'kg' ? 0.45359237 : 1;
  const display = (lb: number) => String(Math.round(lb * factor() * 10) / 10);
  let current = refs().weightLb ?? 0;
  let preview = current;
  let pending = 0;
  unit.value = refs().unit === 'cm' ? 'kg' : 'lb';

  function apply(compare = false): void {
    showCurrent = compare;
    const diff = Math.round((preview - current) * factor() * 10) / 10;
    delta.textContent = current ? (diff > 0 ? '+' : '') + diff + ' ' + unit.value : '—';
    panel.classList.toggle('currentView', compare);
    before.disabled = reset.disabled = !diff;
    before.setAttribute('aria-pressed', String(compare));
    before.textContent = compare ? 'See preview' : 'See current';
    const percent = current ? 50 + 200 * (preview / current - 1) : 50;
    range.style.setProperty('--start', Math.min(50, percent) + '%');
    range.style.setProperty('--end', Math.max(50, percent) + '%');
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => previewWeight(current && !panel.hidden && !showCurrent ? preview / current : 1));
  }

  function sync(): void {
    target.disabled = range.disabled = reset.disabled = !current;
    target.min = range.min = display(current * 0.75);
    target.max = range.max = display(current * 1.25);
    target.value = current ? display(preview) : '';
    range.value = target.value;
    range.setAttribute('aria-valuetext', target.value + ' ' + unit.value);
    target.title = 'Preview range ' + target.min + '–' + target.max + ' ' + unit.value;
    apply();
  }

  base.oninput = () => {
    current = base.validity.valid && base.valueAsNumber > 0 ? base.valueAsNumber / factor() : 0;
    preview = current;
    sync();
  };
  unit.onchange = () => {
    base.value = current ? display(current) : '';
    sync();
  };
  range.oninput = () => {
    preview = range.value === base.value ? current : range.valueAsNumber / factor();
    sync();
  };
  target.oninput = () => {
    if (!target.value || !target.validity.valid) return;
    preview = target.valueAsNumber / factor();
    range.value = target.value;
    range.setAttribute('aria-valuetext', target.value + ' ' + unit.value);
    apply();
  };
  target.onchange = () => {
    preview = target.value ? Math.max(current * 0.75, Math.min(current * 1.25, target.valueAsNumber / factor())) : current;
    sync();
  };
  before.onclick = () => apply(!showCurrent);
  reset.onclick = () => {
    preview = current;
    sync();
  };
  toggle.onclick = () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    byId('stage').classList.toggle('weighing', !panel.hidden);
    preview = current;
    base.value = current ? display(current) : '';
    sync();
    if (!panel.hidden && !current) base.focus();
    if (panel.hidden) frame('full');
    else if (!panel.querySelector('[aria-pressed="true"][data-weight-view]')) frame('full');
  };
}
