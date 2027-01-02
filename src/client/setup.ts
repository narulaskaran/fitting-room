// The owner's review of a setup draft: compare it on the model, then save or discard it.
// A panel beside the model rather than a dialog, so the model can still be turned.
import { escapeHtml, formatNumber } from '../shared/html.js';
import { faceControls, type Likeness, LIMIT } from '../shared/likeness.js';
import { bodyFields, cleanShape } from '../shared/sizing.js';
import type { BodyFieldKey, BodyShape } from '../shared/types.js';
import { byId, toast } from './dom.js';
import { landmarksHtml, wireLandmarks } from './landmarks.js';
import { savedShape } from './storage.js';
import { api, messageOf, newKey } from './studio-api.js';
import { ready, reshape, setLikeness } from './viewer.js';

interface Observation { value: number; unit: string; source: string; date?: string; uncertainty?: number }
interface Progress {
  id: string;
  revision: number;
  status: 'draft' | 'pending' | 'building' | 'ready' | 'failed' | 'applied' | 'discarded';
  error?: string;
  renders: boolean;
  stale: boolean;
  proposal: {
    measurements: Record<string, Observation>;
    adjustments: Partial<BodyShape>;
    weight?: { value: number; unit: string };
    preference?: string;
    likeness?: Likeness;
    template: 'current' | 'mannequin';
    shape?: BodyShape;
  };
}
interface Status {
  draft: { id: string } | null;
  missing: BodyFieldKey[];
  template: 'current' | 'mannequin';
  custom_portrait: boolean;
  restorable: boolean;
}

const onMannequin = (): boolean => new URLSearchParams(location.search).get('preview') === 'mannequin';
const current = (): BodyShape => cleanShape(savedShape()?.shape);
function preview(shape: BodyShape, likeness: Likeness | undefined): void {
  setLikeness(likeness);
  reshape(shape);
}
let timer: ReturnType<typeof setTimeout> | undefined;

function panel(): HTMLElement {
  let found = document.getElementById('setup');
  if (!found) {
    found = document.createElement('section');
    found.id = 'setup';
    found.setAttribute('aria-label', 'Setup review');
    document.body.append(found);
  }
  return found;
}

function close(): void {
  clearTimeout(timer);
  document.getElementById('setup')?.remove();
  preview(current(), savedShape()?.likeness);
  history.replaceState(null, '', onMannequin() ? '/' : location.pathname);
  if (onMannequin()) location.reload();
}

const list = (title: string, rows: string[]): string =>
  rows.length ? `<h3>${title}</h3><ul>${rows.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>` : '';

function facts({ proposal }: Progress, status: Status): string {
  const measured = (estimate: boolean) => Object.entries(proposal.measurements)
    .filter(([, m]) => (m.source === 'estimate') === estimate)
    .map(([key, m]) => `${bodyFields[key as BodyFieldKey]}: ${formatNumber(m.value)} ${m.unit}${m.uncertainty ? ` ± ${formatNumber(m.uncertainty)}` : ''} (${m.source}${m.date ? ', ' + m.date : ''})`);
  const entered = [
    ...measured(false),
    ...(proposal.weight ? [`Weight: ${formatNumber(proposal.weight.value)} ${proposal.weight.unit}`] : []),
    ...(proposal.preference ? [`Preferred fit: ${proposal.preference}`] : []),
  ];
  const visual = Object.entries(proposal.adjustments).map(([key, v]) => `${key[0].toUpperCase() + key.slice(1)} ${v! >= 0 ? '+' : ''}${Math.round(v! * 100)}%`);
  return (
    list('You told it', entered) +
    list('Estimates, for the preview only', measured(true)) +
    list('Visual adjustments, never saved as measurements', visual) +
    list('Likeness, relative to the mannequin', Object.entries(proposal.likeness ?? {}).map(([key, v]) => `${key.replace(/([A-Z])/g, ' $1').toLowerCase()} ${v! >= 0 ? '+' : ''}${Math.round(v! * 100)}%`)) +
    (status.missing.length ? `<p class="muted">Not given: ${escapeHtml(status.missing.map((k) => bodyFields[k].toLowerCase()).join(', '))}.</p>` : '')
  );
}

export async function reviewSetup(): Promise<void> {
  clearTimeout(timer);
  try {
    const status = await api<Status>('GET', '/setup');
    const draft = status.draft && (await api<Progress>('GET', '/setup/drafts/' + status.draft.id));
    await ready;
    show(status, draft);
  } catch (error) {
    toast(messageOf(error));
  }
}

function show(status: Status, draft: Progress | null): void {
  const box = panel();
  const restore = status.restorable ? '<button id="setuprestore" class="link">Switch back to the previous avatar</button>' : '';
  const head = '<div class="between"><h2>Setup review</h2><button id="setupclose" class="outline">Close</button></div>';
  const wire = (id: string, run: () => unknown) => {
    const el = box.querySelector<HTMLButtonElement>('#' + id);
    if (!el) return;
    el.onclick = async () => {
      el.disabled = true;
      try {
        await run();
      } catch (error) {
        toast(messageOf(error));
        void reviewSetup();
      }
    };
  };
  const finish = () => {
    // Saved records and the chosen model are read again from the start.
    location.href = '/#setup';
    location.reload();
  };

  if (!draft) {
    box.innerHTML = `${head}<p>No setup draft is open. Ask your setup agent to start one.</p>${restore}`;
  } else {
    const { proposal } = draft;
    const replaces = proposal.template === 'mannequin' && status.custom_portrait && status.template !== 'mannequin';
    const built = draft.status === 'ready' && !draft.stale;
    const building = ['pending', 'building'].includes(draft.status);
    const sizing = Object.values(proposal.measurements).some((m) => m.source !== 'estimate') || proposal.weight || proposal.preference;
    box.innerHTML = `${head}
      ${facts(draft, status)}
      ${replaces ? `<p><strong>Saving the avatar replaces your own avatar in the studio with the adjustable mannequin.</strong> Your file is kept, and you can switch back here.${onMannequin() ? '' : ' <a href="/?preview=mannequin#setup">See it on the mannequin</a>'}</p>` : ''}
      ${draft.stale ? '<p>Your sizing or avatar changed after this draft started. Discard it and start again.</p>' : ''}
      ${draft.error ? `<p>${escapeHtml(draft.error)}</p>` : ''}
      ${built ? '<div class="segments" role="group" aria-label="Compare"><button data-shape="current" aria-pressed="false">Current</button><button data-shape="proposed" aria-pressed="true" class="on">Proposed</button></div>' : ''}
      <div class="actions">
        ${!built && !draft.stale ? `<button id="setupbuild" class="primary"${building ? ' disabled' : ''}>${building ? 'Building…' : 'Build preview'}</button>` : ''}
        ${built && sizing ? '<button id="setupboth" class="primary">Save sizing and avatar</button>' : ''}
        ${built ? `<button id="setupavatar" class="${sizing ? '' : 'primary'}">${sizing ? 'Save avatar only' : 'Save avatar'}</button>` : ''}
        ${sizing && !draft.stale ? '<button id="setupsizing">Save sizing only</button>' : ''}
        <button id="setupdiscard">Discard</button>
      </div>
      ${built ? landmarksHtml : ''}
      ${status.custom_portrait && status.template !== 'mannequin' && proposal.template !== 'mannequin' ? '<p class="muted">Neck and face detail shows only on the adjustable mannequin. <button id="setupmannequin" class="link">Use the mannequin for this draft</button></p>' : ''}
      ${Object.keys(proposal.likeness ?? {}).some((k) => (faceControls as readonly string[]).includes(k)) && !draft.stale ? '<button id="setupnoface" class="link">Remove the face detail</button>' : ''}
      ${built && draft.renders ? '<button id="setupshare" class="link">Let my agent see this preview for ten minutes</button><p id="setupcode" role="status"></p>' : ''}
      ${restore}`;

    const path = '/setup/drafts/' + draft.id;
    const post = (action: string, body: object = {}) => api('POST', `${path}/${action}`, body, { 'If-Match': `"${draft.revision}"`, 'Idempotency-Key': newKey() });
    const save = async (selection: string) => {
      if (selection !== 'sizing' && replaces && !confirm('Replace your own avatar with the mannequin? Your file is kept.')) return void reviewSetup();
      await post('apply', { selection });
      finish();
    };
    wire('setupboth', () => save('both'));
    wire('setupavatar', () => save('avatar'));
    wire('setupsizing', () => save('sizing'));
    wire('setupbuild', async () => {
      await post('previews');
      await reviewSetup();
    });
    wire('setupdiscard', async () => {
      if (!confirm('Discard this draft?')) return void reviewSetup();
      await post('discard');
      close();
    });
    /** Changes the draft, then rebuilds it so the model shows the change. */
    const change = async (changes: object) => {
      const { revision } = await api<{ revision: number }>('PATCH', path, changes, { 'If-Match': `"${draft.revision}"`, 'Idempotency-Key': newKey() });
      await api('POST', path + '/previews', {}, { 'If-Match': `"${revision}"`, 'Idempotency-Key': newKey() });
      await reviewSetup();
    };
    wire('setupmannequin', () => change({ template: 'mannequin' }));
    wire('setupnoface', () => change({ likeness: Object.fromEntries(faceControls.map((k) => [k, null])) }));
    if (box.querySelector('#photofit')) {
      wireLandmarks(box, async (_pose, { silhouette, likeness, limited }) => {
        // A photo replaces how the model looks, not what was measured.
        const built = proposal.shape;
        const adjustments: Partial<BodyShape> = {};
        const kept: string[] = [];
        for (const [key, ratio] of Object.entries(silhouette) as Array<[keyof BodyShape, number]>) {
          if (key !== 'shoulders' && !status.missing.includes(key as BodyFieldKey)) {
            kept.push(key);
            continue;
          }
          const base = built ? built[key] - (proposal.adjustments[key] ?? 0) : current()[key];
          adjustments[key] = Math.round(Math.max(-LIMIT, Math.min(LIMIT, 1 + ratio - base)) * 1000) / 1000;
        }
        if (kept.length) toast(`Your measured ${kept.join(' and ')} stays in charge.`);
        if (limited.length) toast(`The mannequin cannot fully match your ${limited.join(', ')}.`);
        await change({ likeness, ...(Object.keys(adjustments).length ? { adjustments } : {}) });
      });
    }
    wire('setupshare', async () => {
      if (!confirm('Your agent will see the mannequin in this shape, and its model provider may receive those images. Allow it for ten minutes?')) return void reviewSetup();
      const face = Object.keys(proposal.likeness ?? {}).some((k) => (faceControls as readonly string[]).includes(k))
        && confirm('Also show it your face detail? That can make the images recognisable. Choose Cancel to share a plain head.');
      const { token } = await api<{ token: string }>('POST', '/setup/share', { id: draft.id, revision: draft.revision, face });
      byId('setupcode').textContent = 'Give your agent this code: ' + token;
    });
    const compare = box.querySelectorAll<HTMLButtonElement>('[data-shape]');
    compare.forEach((button) => {
      button.onclick = () => {
        if (button.dataset.shape === 'proposed') preview(cleanShape(proposal.shape), proposal.likeness);
        else preview(current(), savedShape()?.likeness);
        compare.forEach((b) => {
          b.classList.toggle('on', b === button);
          b.setAttribute('aria-pressed', String(b === button));
        });
      };
    });
    if (built) preview(cleanShape(proposal.shape), proposal.likeness);
    else preview(current(), savedShape()?.likeness);
    if (building) timer = setTimeout(() => void reviewSetup(), 1000);
  }

  wire('setupclose', close);
  wire('setuprestore', async () => {
    await api('POST', '/setup/restore', {});
    finish();
  });
}
