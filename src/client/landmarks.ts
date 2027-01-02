// Marking points on a photo of one's own. The photo is read into this tab only:
// it is never uploaded or stored, and only the resulting adjustments are sent.
import { type Fitted, fitLandmarks, guides, type Point, type Pose } from '../shared/likeness.js';

export const landmarksHtml = `<details id="photofit"><summary>Fit from a photo</summary>
  <p>Use a level, evenly lit view in everyday clothes: full length for the body, closer for the face and profile, each including the neck. The photo stays in this tab. Only visual adjustments are saved, never measurements.</p>
  <label>View<select id="setuppose"><option value="body">Body, from the front</option><option value="face">Face, from the front</option><option value="side">Head and upper back, from the side</option></select></label>
  <input id="setupphoto" type="file" accept="image/jpeg,image/png,image/webp" aria-label="Photo">
  <p id="setupguide" role="status"></p>
  <canvas id="setupmarks" hidden></canvas>
  <div class="actions"><button id="setupundo" type="button">Undo point</button><button id="setupfit" type="button" class="primary" disabled>Use these points</button></div>
</details>`;

export function wireLandmarks(box: HTMLElement, use: (pose: Pose, fitted: Fitted) => Promise<void>): void {
  const find = <T extends HTMLElement>(id: string): T => box.querySelector<T>('#' + id)!;
  const canvas = find<HTMLCanvasElement>('setupmarks');
  const picker = find<HTMLInputElement>('setupphoto');
  const pose = find<HTMLSelectElement>('setuppose');
  const guide = find('setupguide');
  const save = find<HTMLButtonElement>('setupfit');
  const points: Point[] = [];
  let image: ImageBitmap | undefined;
  const view = (): Pose => pose.value as Pose;
  const forget = (): void => {
    image?.close();
    image = undefined;
    canvas.width = canvas.height = 0;
    canvas.hidden = true;
    points.length = 0;
    save.disabled = true;
  };
  const draw = (): void => {
    if (!image) return;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const { x, y } of points) {
      ctx.beginPath();
      ctx.arc(x, y, Math.max(3, canvas.width / 150), 0, 2 * Math.PI);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.stroke();
    }
    const next = guides[view()][points.length];
    save.disabled = Boolean(next);
    guide.textContent = next ? `Point ${points.length + 1} of ${guides[view()].length}: mark the ${next}. Left and right are as you see them.` : 'Check the points, then use them.';
  };
  picker.onchange = async () => {
    const file = picker.files?.[0];
    if (!file) return;
    forget();
    try {
      if (file.size > 15_000_000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('unsupported');
      image = await createImageBitmap(file);
      const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
      canvas.width = image.width * scale;
      canvas.height = image.height * scale;
      canvas.hidden = false;
      draw();
    } catch {
      guide.textContent = 'Use a JPEG, PNG or WebP under 15 MB.';
    }
    picker.value = '';
  };
  pose.onchange = () => {
    points.length = 0;
    draw();
  };
  canvas.onclick = (event) => {
    if (points.length >= guides[view()].length) return;
    const rect = canvas.getBoundingClientRect();
    points.push({ x: ((event.clientX - rect.left) * canvas.width) / rect.width, y: ((event.clientY - rect.top) * canvas.height) / rect.height });
    draw();
  };
  find('setupundo').onclick = () => {
    points.pop();
    draw();
  };
  save.onclick = async () => {
    try {
      const fitted = fitLandmarks(view(), points);
      save.disabled = true;
      await use(view(), fitted);
      forget();
    } catch (error) {
      guide.textContent = (error as Error).message;
    }
  };
}
