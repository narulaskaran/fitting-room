import { byId } from './dom.js';
import { refs } from './storage.js';
import { previewWeight } from './viewer.js';

export function initWeightPreview(): void {
  const toggle = byId('weight');
  const panel = byId('weightPanel');
  const unit = byId<HTMLSelectElement>('weightUnit');
  const base = byId<HTMLInputElement>('weightBase');
  const target = byId<HTMLInputElement>('weightTarget');
  const range = byId<HTMLInputElement>('weightRange');
  const reset = byId<HTMLButtonElement>('weightReset');
  const factor = () => unit.value === 'kg' ? 0.45359237 : 1;
  const display = (lb: number) => String(Math.round(lb * factor() * 10) / 10);
  let current = refs().weightLb ?? 0;
  let preview = current;
  let pending = 0;
  unit.value = refs().unit === 'cm' ? 'kg' : 'lb';

  function apply(): void {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => previewWeight(current && !panel.hidden ? preview / current : 1));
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
    preview = range.valueAsNumber / factor();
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
  };
}
