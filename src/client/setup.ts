// The owner's review of a setup draft: compare it on the model, then save or discard it.
// A panel beside the model rather than a dialog, so the model can still be turned.
import { escapeHtml, formatNumber } from '../shared/html.js';
import { bodyFields, cleanShape } from '../shared/sizing.js';
import type { BodyFieldKey, BodyShape } from '../shared/types.js';
import { byId, toast } from './dom.js';
import { savedShape } from './storage.js';
import { api, messageOf, newKey } from './studio-api.js';
import { ready, reshape } from './viewer.js';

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
  reshape(current());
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
        ${built ? '<button id="setupboth" class="primary">Save both</button><button id="setupavatar">Save avatar only</button>' : ''}
        ${sizing && !draft.stale ? '<button id="setupsizing">Save sizing only</button>' : ''}
        <button id="setupdiscard">Discard</button>
      </div>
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
    wire('setupshare', async () => {
      if (!confirm('Your agent will see the mannequin in this shape, and its model provider may receive those images. Allow it for ten minutes?')) return void reviewSetup();
      const { token } = await api<{ token: string }>('POST', '/setup/share', { id: draft.id, revision: draft.revision });
      byId('setupcode').textContent = 'Give your agent this code: ' + token;
    });
    const compare = box.querySelectorAll<HTMLButtonElement>('[data-shape]');
    compare.forEach((button) => {
      button.onclick = () => {
        reshape(button.dataset.shape === 'proposed' ? cleanShape(proposal.shape) : current());
        compare.forEach((b) => {
          b.classList.toggle('on', b === button);
          b.setAttribute('aria-pressed', String(b === button));
        });
      };
    });
    reshape(built ? cleanShape(proposal.shape) : current());
    if (building) timer = setTimeout(() => void reviewSetup(), 1000);
  }

  wire('setupclose', close);
  wire('setuprestore', async () => {
    await api('POST', '/setup/restore', {});
    finish();
  });
}
