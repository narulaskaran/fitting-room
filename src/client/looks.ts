import { escapeHtml } from '../shared/html.js';
import { styles } from '../shared/sizing.js';
import { byId, compactCanvas, icon, modal, modalBody, popup, toast } from './dom.js';
import type { ModalContext } from './modals.js';
import { removeSaved, shelf } from './storage.js';
import { capture, ready } from './viewer.js';

// In comparison mode only the editable right-hand outfit belongs in the thumbnail.
function lookThumbnail(comparing: boolean): string {
  const snap = capture();
  const w = comparing ? snap.width / 2 : snap.width;
  const canvas = document.createElement('canvas');
  canvas.width = 170;
  canvas.height = 220;
  const width = Math.min(w, snap.height * 0.77);
  canvas
    .getContext('2d')!
    .drawImage(snap, snap.width - w + (w - width) / 2, 0, width, snap.height, 0, 0, 170, 220);
  return compactCanvas(canvas, 170, 220);
}

export async function openSaveLook(ctx: ModalContext): Promise<void> {
  await ready;
  const look = ctx.getLook();
  popup(
    'Save look',
    `<form id="saveform"><label>Look name<input id="lookname" required pattern=".*\\S.*" title="Enter a look name" maxlength="70" value="${escapeHtml(look[0].name || styles[look[0].id])} + ${escapeHtml(styles[look[1].id])}"></label>
  <small>Includes size charts and sampled fabrics. In comparison mode, the right outfit is saved.</small><button class="wide primary">Save look</button></form>`,
  );
  const nameInput = byId<HTMLInputElement>('lookname');
  nameInput.select();
  const form = byId<HTMLFormElement>('saveform');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const submit = form.querySelector('button')!;
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      await shelf('put', {
        id: Date.now(),
        name: nameInput.value.trim(),
        look: ctx.getLook().map((item) => ctx.saveReference(item)),
        pic: lookThumbnail(Boolean(ctx.getAnchor())),
      });
      await ctx.refreshCounts();
      if (form.isConnected) modal().close();
      toast('Look saved');
    } catch {
      submit.disabled = false;
      toast('Could not save this look. Try again.');
    }
  };
}

export async function openSavedLooks(ctx: ModalContext): Promise<void> {
  const list = (await shelf('getAll')).reverse();
  popup(
    'Saved looks',
    list.length
      ? list
          .map(
            (l, i) => `<div class="row"><img class="lookpic" src="${escapeHtml(l.pic)}" alt=""><div class="grow"><strong>${escapeHtml(l.name.trim() || 'Untitled look')}</strong>
  <small>${l.look.map((x) => escapeHtml(styles[x.id] + ' ' + x.size)).join(' · ')}</small>
  <div><button class="link" data-load="${i}">Wear</button> &nbsp; <button class="link" data-compare="${i}">Compare</button></div></div>
  <button title="Delete" class="circle" data-delete="${i}">${icon('close')}</button></div>`,
          )
          .join('')
      : '<p>Try an outfit, then use Save look to keep it here.</p>',
  );

  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-load]')
    .forEach((b) => {
      b.onclick = () => {
        ctx.setAnchor(null);
        ctx.setLook(list[Number(b.dataset.load)].look.map((item) => ctx.restoreReference(item)));
        modal().close();
      };
    });
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-compare]')
    .forEach((b) => {
      b.onclick = () => {
        ctx.setAnchor(list[Number(b.dataset.compare)].look.map((item) => ctx.restoreReference(item)));
        ctx.update();
        modal().close();
        toast('Saved look on the left · current on the right');
      };
    });
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-delete]')
    .forEach((b) => {
      b.onclick = async () => {
        if (confirm('Delete this saved look?')) {
          if (!(await removeSaved(list[Number(b.dataset.delete)].id))) return;
          await ctx.refreshCounts();
          void openSavedLooks(ctx);
        }
      };
    });
}
