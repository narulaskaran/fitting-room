import * as T from 'three';
import { displace, type Likeness } from '../shared/likeness.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { BodyShape, LookItem } from '../shared/types.js';
import { byId } from './dom.js';
import { faceOffset, previewShape } from '../shared/weight.js';
import { measured } from './fit.js';

const stage = byId('viewport');
const camera = new T.PerspectiveCamera(25, 1, 0.01, 20);
const renderer = new T.WebGLRenderer({ alpha: true, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
stage.append(renderer.domElement);

const orbit = new OrbitControls(camera, renderer.domElement);
orbit.minDistance = 0.5;
orbit.maxDistance = 12;
orbit.minPolarAngle = 0.32;
orbit.maxPolarAngle = 2.36;
orbit.autoRotateSpeed = 1.45;

let dirty = true;
let doubleView = false;
let clay = false;
let distance = 5;
let lastTime = 0;

const shadow = document.createElement('canvas');
shadow.width = shadow.height = 256;
const shadowCtx = shadow.getContext('2d')!;
const gradient = shadowCtx.createRadialGradient(128, 128, 0, 128, 128, 128);
gradient.addColorStop(0, '#29241e');
gradient.addColorStop(0.42, '#29241e88');
gradient.addColorStop(1, '#29241e00');
shadowCtx.fillStyle = gradient;
shadowCtx.fillRect(0, 0, 256, 256);
const shadowTexture = new T.CanvasTexture(shadow);
const clayMat = new T.MeshStandardMaterial({ color: 0xcdbfb1, roughness: 0.85, side: T.DoubleSide });
const blank = new T.Texture();

interface FigureMeta {
  height: number;
  z: number;
  demo?: boolean;
}

// Body proportions as multipliers on the base model, applied to the body and
// everything worn on it. Bands follow typical adult proportions of height.
let shape: BodyShape = { height: 1, shoulders: 1, chest: 1, waist: 1, hip: 1 };
let baseShape = shape;
let weightRatio = 1;
let likeness: Likeness | undefined;
/** Visual likeness for the mannequin only. A portrait of the owner's own is left as it is. */
export function setLikeness(value?: Likeness): void {
  likeness = value && Object.keys(value).length ? value : undefined;
  reshape({});
}
let shapeKey = '';
let figure: FigureMeta | null = null;

function widthBands(): ReadonlyArray<readonly [number, number]> {
  const { hip, waist, chest, shoulders } = shape;
  return [
    [0.05, 1],
    [0.28, 1 + (hip - 1) * 0.35],
    [0.46, 1 + (hip - 1) * 0.8],
    [0.52, hip],
    [0.62, waist],
    [0.72, chest],
    [0.8, shoulders],
    [0.86, 1],
  ];
}
let bands = widthBands();

function widthAt(t: number): number {
  const pts = bands;
  if (t <= pts[0][0] || t >= pts[pts.length - 1][0]) return 1;
  for (let i = 1; i < pts.length; i++) {
    if (t <= pts[i][0]) {
      const [t0, a] = pts[i - 1];
      const [t1, b] = pts[i];
      const k = T.MathUtils.smoothstep(t, t0, t1);
      return a + (b - a) * k;
    }
  }
  return 1;
}

function warp(x: number, y: number, z: number, originY: number, out: T.Vector3): T.Vector3 {
  if (!figure) return out.set(x, y, z);
  // GLB vertices are relative to a translated node, with the floor at world Y = 0.
  const worldY = y + originY;
  const f = widthAt(worldY / figure.height);
  if (figure.demo && likeness && worldY > 1.1) {
    const [dx, dy, dz] = displace(x, worldY, z, likeness);
    return out.set((x + dx) * f, (worldY + dy) * shape.height - originY, figure.z + (z + dz - figure.z) * f);
  }
  return out.set(x * f, worldY * shape.height - originY, figure.z + (z - figure.z) * f);
}

const point = new T.Vector3();

interface FabricUniforms {
  tone: { value: T.Color };
  motif: { value: number };
  tile: { value: T.Texture };
  pitch: { value: number };
  norm: { value: number };
  part: { value: number };
}

function fabric(original: T.MeshStandardMaterial, group: number): {
  mat: T.MeshStandardMaterial;
  uniforms: FabricUniforms;
} {
  const mat = original.clone();
  mat.roughness = 0.95;
  const uniforms: FabricUniforms = {
    tone: { value: new T.Color() },
    motif: { value: 0 },
    tile: { value: blank },
    pitch: { value: 0.1 },
    norm: { value: [0.75, 0.014, 0.8][group] },
    part: { value: group },
  };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader =
      'varying vec3 coord;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ncoord=position;');
    shader.fragmentShader =
      'varying vec3 coord; uniform vec3 tone; uniform float norm,motif,pitch,part; uniform sampler2D tile;\n' +
      shader.fragmentShader.replace(
        '#include <map_fragment>',
        `
      #include <map_fragment>
      float lum=dot(diffuseColor.rgb,vec3(.25,.65,.1));
      float shade=clamp(pow(max(.001,lum)/norm,part==1.? .49:.84),.26,1.43);
      vec3 color=tone;
      vec2 uv=vec2(coord.x+.32*coord.z,coord.y+.012*cos(coord.x*10.)+.009*coord.z)/pitch;
      vec3 accent=dot(color,vec3(.3,.6,.1))>.42?vec3(.048,.068,.076):vec3(.91,.84,.7);
      if(motif==1.) color=mix(color,accent,smoothstep(.29,.31,abs(fract(uv.y)-.5)));
      if(motif==2.) {
        vec2 band=abs(fract(uv)-.5);
        color=mix(color,accent,.24*(step(.3,band.x)+step(.3,band.y))+.24*step(.46,max(band.x,band.y)));
      }
      if(motif==3.) color=texture2D(tile,uv).rgb;
      if(motif==4. && coord.z>.072 && part==0.){
        vec2 sticker=(coord.xy-vec2(0.,-.325))/(pitch*2.4)+.5;
        if(min(sticker.x,sticker.y)>0. && max(sticker.x,sticker.y)<1.) color=texture2D(tile,sticker).rgb;
      }
      if(motif==5. && part==0.){
        vec2 panel=vec2(coord.x/.338+.5,(coord.y+.635)/.52);
        float edge=smoothstep(.025,.105,coord.z)*smoothstep(.0,.045,min(panel.y,1.-panel.y));
        color=mix(color,texture2D(tile,clamp(panel,vec2(.005),vec2(.995))).rgb,edge);
      }
      diffuseColor.rgb=color*shade;
    `,
      );
  };
  return { mat, uniforms };
}

interface MeshEntry {
  o: T.Mesh;
  name: string;
  group: number;
  mat: T.Material;
  uniforms?: FabricUniforms;
  positions?: Float32Array;
  orig: Float32Array;
  originY: number;
}

interface TileSlot {
  url?: string;
  tex?: T.Texture | null;
}

// Bake a relative morph once so dragging the slider only changes a GPU
// influence. Keep the imported normals (including smoothing) at neutral.
function addFaceMorph(mesh: T.Mesh, neck: boolean): void {
  const geo = mesh.geometry;
  geo.computeBoundingBox();
  const box = geo.boundingBox!;
  const size = box.getSize(new T.Vector3());
  const center = box.getCenter(new T.Vector3());
  const pos = geo.getAttribute('position');
  const offset = new T.BufferAttribute(new Float32Array(pos.count * 3), 3);
  const posed = pos.clone();
  for (let i = 0; i < pos.count; i++) {
    const [dx, dy, dz] = faceOffset(
      (pos.getX(i) - center.x) * 2 / size.x,
      (pos.getY(i) - box.min.y) / size.y,
      (pos.getZ(i) - box.min.z) / size.z,
      neck,
    );
    offset.setXYZ(i, dx * size.x / 2, dy * size.y, dz * size.z);
    posed.setXYZ(i, pos.getX(i) + offset.getX(i), pos.getY(i) + offset.getY(i), pos.getZ(i) + offset.getZ(i));
  }
  const scratch = new T.BufferGeometry().setIndex(geo.index);
  scratch.setAttribute('position', pos);
  scratch.computeVertexNormals();
  const neutral = scratch.getAttribute('normal').clone();
  scratch.setAttribute('position', posed);
  scratch.computeVertexNormals();
  const normals = scratch.getAttribute('normal') as T.BufferAttribute;
  for (let i = 0; i < normals.array.length; i++) normals.array[i] -= neutral.array[i];
  geo.morphTargetsRelative = true;
  geo.morphAttributes.position = [offset];
  geo.morphAttributes.normal = [normals];
  mesh.updateMorphTargets();
}

function studio() {
  const scene = new T.Scene();
  const meshes: MeshEntry[] = [];
  const key = new T.DirectionalLight(0xfff5ef, 1.05);
  const edge = new T.DirectionalLight(0xf1f6ff, 1.16);
  key.position.set(-3, 5, 5);
  edge.position.set(3, 4, -4);
  const fill = new T.HemisphereLight(0xfffcfa, 0xe8e3df, 2.49);
  scene.add(key, edge, fill);

  function ground(x: number, z: number, w: number, d: number, opacity: number): void {
    const plane = new T.Mesh(
      new T.PlaneGeometry(w, d),
      new T.MeshBasicMaterial({ map: shadowTexture, transparent: true, depthWrite: false, opacity }),
    );
    plane.rotation.x = -Math.PI / 2;
    plane.position.set(x, -0.002, z);
    scene.add(plane);
  }
  ground(0, 0.02, 1.15, 0.7, 0.26);
  for (const side of [-1, 1]) ground(side * 0.123, 0.025, 0.22, 0.42, 0.64);

  function add(model: T.Object3D, demo: boolean): void {
    const obj = model.clone();
    obj.updateMatrixWorld(true);
    obj.traverse((node) => {
      if (!(node instanceof T.Mesh)) return;
      const o = node;
      const name: string = o.userData.name || o.name;
      if (demo && /^(Leg|Forearm)/.test(name)) {
        o.material = new T.MeshStandardMaterial({ color: 0xb79e89, roughness: 0.95, side: T.DoubleSide });
      }
      const group = /^(Crewneck|Sleeve|Collar|Placket)/.test(name)
        ? 0
        : /^Trousers/.test(name)
          ? 1
          : /^(Court|Lace|Outsole)/.test(name)
            ? 2
            : -1;
      const origMat = o.material as T.MeshStandardMaterial;
      const base = group < 0 ? { mat: origMat } : fabric(origMat, group);
      if ('map' in base.mat && base.mat.map) base.mat.map.anisotropy = 4;

      let positions: Float32Array | undefined;
      o.geometry = o.geometry.clone();
      if (/^(Portrait|Mannequin|Neck)/.test(name)) addFaceMorph(o, name === 'Neck');
      const orig = (o.geometry.attributes.position.array as Float32Array).slice();
      if (/^(Crewneck|Sleeve|Trousers)/.test(name)) {
        // The exporter groups the two triangle windings into separate
        // halves. Put both triangles of each quad next to one another so a
        // cropped sleeve or shorts hem always ends on a complete row.
        const idx = o.geometry.index!.array as Uint16Array | Uint32Array;
        const half = idx.length / 2;
        const src = idx.slice();
        for (let i = 0; i < half; i += 3) {
          idx.set(src.subarray(i, i + 3), 2 * i);
          idx.set(src.subarray(i + half, i + half + 3), 2 * i + 3);
        }
        positions = (o.geometry.attributes.position.array as Float32Array).slice();
      }
      meshes.push({ o, name, group, ...base, positions, orig, originY: o.matrixWorld.elements[13] });
    });
    if (!figure) {
      const box = new T.Box3().setFromObject(obj);
      figure = { height: box.max.y || 1.75, z: (box.min.z + box.max.z) / 2 };
    }
    scene.add(obj);
  }

  const tiles: TileSlot[] = [{}, {}, {}];

  function update(look: LookItem[]): void {
    fill.intensity = clay ? 1.3 : 2.49;
    key.intensity = clay ? 2.35 : 1.05;
    look.forEach((item, i) => {
      const slot = tiles[i];
      if (slot.url === item.patch) return;
      slot.tex?.dispose();
      slot.url = item.patch;
      slot.tex = null;
      if (item.patch) {
        const tex = new T.TextureLoader().load(item.patch, () => (dirty = true));
        tex.wrapS = tex.wrapT = T.RepeatWrapping;
        tex.colorSpace = T.SRGBColorSpace;
        slot.tex = tex;
      }
    });

    const ratios = look.map((item, i) => measured(item, i).relative || []);
    const polo = [0, 3].includes(look[0].id);
    const shortSleeve = look[0].id >= 2;
    const shorts = look[1].id === 7;

    for (const { o, name, group, mat, uniforms: u, positions, orig, originY } of meshes) {
      o.material = clay ? clayMat : mat;
      if (o.morphTargetInfluences) {
        o.morphTargetInfluences[0] = T.MathUtils.clamp((weightRatio - 1) * 4, -1, 1);
      }
      // Likeness reshapes the mannequin's head, which otherwise only grows with height.
      const rigidHead = /^(Portrait|Ear|Mannequin)/.test(name) && !(likeness && figure?.demo);
      const state = rigidHead ? shape.height : shapeKey;
      if (!positions && o.userData.shapeState !== state) {
        o.userData.shapeState = state;
        const attr = o.geometry.attributes.position;
        for (let j = 0; j < orig.length; j += 3) {
          if (rigidHead) {
            point.set(orig[j], (orig[j + 1] + originY) * shape.height - originY, orig[j + 2]);
          } else {
            warp(orig[j], orig[j + 1], orig[j + 2], originY, point);
          }
          attr.setXYZ(j / 3, point.x, point.y, point.z);
        }
        attr.needsUpdate = true;
        if (!rigidHead || o.userData.reshaped) o.geometry.computeVertexNormals();
        o.userData.reshaped = !rigidHead;
        o.geometry.computeBoundingSphere();
      }
      if (/^(Collar|Placket|Button)/.test(name)) o.visible = polo;
      if (name.startsWith('Leg')) o.visible = shorts;
      if (name.startsWith('Forearm')) o.visible = shortSleeve;
      if (group < 0 || !u) continue;

      const item = look[group];
      const sole = name.startsWith('Outsole');
      u.tone.value.set(sole ? [0xede7de, 0xad7e4c, 0x252527, 0xede7de][item.id - 8] : item.color);
      u.motif.value =
        /^(Collar|Placket|Outsole|Lace)/.test(name) ||
        (name.startsWith('Sleeve') && ['Front', 'Print'].includes(item.pattern))
          ? 0
          : ['Solid', 'Stripe', 'Check', 'Fabric', 'Print', 'Front'].indexOf(item.pattern);
      u.tile.value = tiles[group].tex || blank;
      u.pitch.value = (item.scale || 10) * 0.01;
      if (!positions) continue;

      const geometryState = [item.id, item.size, item.cut, item.length, shapeKey, ...ratios[group]].join('/');
      if (o.userData.geometryState === geometryState) continue;
      o.userData.geometryState = geometryState;

      const geo = o.geometry;
      const attr = geo.attributes.position;
      const sleeve = name.startsWith('Sleeve');
      const fit = item.cut - 1;
      const bias =
        group === 0
          ? (['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'].indexOf(item.size) - 3) * 0.04
          : shorts
            ? (['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'].indexOf(item.size) - 2) * 0.05
            : (parseFloat(item.size) - 34) * 0.014;
      const [widthDelta, second, third] = ratios[group];
      const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
      const easeVal = clamp(widthDelta ?? fit * 0.065 + (Number.isFinite(bias) ? bias : 0), -0.125, 0.18);
      const hem =
        group === 0
          ? clamp(third ?? 0, -0.055, 0.075) * 0.54 + (item.length || 0) * 0.006
          : clamp(second ?? (Number(item.size.split('×')[1] || 34) - 34) * 0.011, -0.055, 0.029);
      const smooth = T.MathUtils.smoothstep;

      let limit = Infinity;
      if (sleeve && shortSleeve) limit = 6 * 64 * 34;
      if (group === 1 && shorts) {
        limit = 6 * 80 * (56 + Math.round((item.length || 0) * 2 + clamp(second ?? 0, -0.25, 0.25) * 19));
      }
      geo.setDrawRange(0, limit);

      for (let j = 0; j < positions.length; j += 3) {
        let x = positions[j];
        let y = positions[j + 1];
        let z = positions[j + 2];
        const row = -y / 0.0014625 + 162;
        const sign = Math.sign(x);
        if (group === 0) {
          if (sleeve) {
            const f = smooth(row, 260, 355) * (1 - smooth(row, 475, 590));
            const width = shortSleeve ? Math.max(0.045, easeVal) : easeVal;
            x += (x - sign * 0.202) * width * 1.5 * f;
            z += (z + 0.045) * width * f;
          } else {
            const f = smooth(row, 235, 335) * (1 - 0.75 * smooth(row, 500, 595));
            x *=
              1 +
              easeVal * f +
              clamp(second ?? 0, -0.055, 0.055) * smooth(row, 230, 268) * (1 - smooth(row, 275, 355));
            z *= 1 + easeVal * f;
            y -= clamp(hem, -0.026, 0.035) * smooth(row, 370, 605);
          }
        } else {
          const f = smooth(row, 690, 842);
          const leg = clamp(third ?? easeVal, -0.07, 0.24);
          const amount = (shorts ? Math.max(0.035, leg) : leg) + [0, 0.13, 0.33, 0.07][item.id - 4];
          x += (x - sign * (0.095 + 0.025 * smooth(row, 715, 1050))) * amount * f;
          z += (z + 0.023) * amount * f * 0.84;
          if (!shorts) y -= hem * smooth(row, 824, 1148);
        }
        warp(x, y, z, originY, point);
        attr.setXYZ(j / 3, point.x, point.y, point.z);
      }
      attr.needsUpdate = true;
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
    }
    dirty = true;
  }

  return { scene, add, update };
}

const rooms = [studio(), studio()];
let looks: [LookItem[], LookItem[] | null] | null = null;

export function show(a: LookItem[], b: LookItem[] | null = null): void {
  looks = [a, b];
  rooms[0].update(a);
  if (b) rooms[1].update(b);
  if (doubleView !== Boolean(b)) {
    doubleView = Boolean(b);
    resize();
  }
}

export function reshape(next: Partial<BodyShape>): void {
  baseShape = { ...baseShape, ...next };
  shape = previewShape(baseShape, 1, weightRatio);
  bands = widthBands();
  shapeKey = Object.values(shape).join('/') + JSON.stringify(likeness ?? null);
  if (looks) show(looks[0], looks[1]);
}

export function previewWeight(ratio: number): void {
  weightRatio = ratio;
  reshape({});
}

export const isDemo = (): boolean => Boolean(figure?.demo);

export function rotate(on: boolean): void {
  orbit.autoRotate = on;
  byId('spin').setAttribute('aria-pressed', String(on));
}

type View = 'full' | 'top' | 'bottom' | 'face' | 'profile';
let activeView: View = 'full';
export function frame(view: View = 'full'): void {
  activeView = view;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-weight-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.weightView === view));
  }
  const closeUp = view === 'face' || view === 'profile';
  rotate(false);
  const [height, dist] =
    view === 'top'
      ? [1.29, 2.38]
      : view === 'bottom'
        ? [0.53, 2.8]
        : closeUp
          ? [((figure?.height ?? 1.75) - 0.128) * shape.height, 0.76]
          : [0.856, distance];
  const radius = Math.max(dist, (closeUp ? 0.58 : 1.39) / camera.aspect);
  orbit.target.set(0, height, 0);
  if (view === 'profile') {
    orbit.target.z = 0.02;
    camera.position.set(radius, height, orbit.target.z);
  } else camera.position.set(0, height + (closeUp ? 0 : 0.067 * dist), radius);
  orbit.update();
  dirty = true;
}

function resize(): void {
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h);
  camera.aspect = w / h / (doubleView ? 2 : 1);
  camera.updateProjectionMatrix();
  distance = Math.max(4.36, 1.43 / camera.aspect);
  frame(activeView);
}

new ResizeObserver(resize).observe(stage);
orbit.addEventListener('change', () => (dirty = true));
orbit.addEventListener('start', () => rotate(false));

byId('spin').onclick = () => rotate(!orbit.autoRotate);
byId('clay').onclick = () => {
  clay = !clay;
  byId('clay').setAttribute('aria-pressed', String(clay));
  if (looks) show(looks[0], looks[1]);
};

for (const [id, factor] of [
  ['in', 0.82],
  ['out', 1.22],
] as const) {
  byId(id).onclick = () => {
    camera.position.sub(orbit.target).multiplyScalar(factor).add(orbit.target);
    orbit.update();
  };
}

function paint(): void {
  const width = stage.clientWidth / (doubleView ? 2 : 1);
  const height = stage.clientHeight;
  renderer.setScissorTest(true);
  for (let i = 0; i < (doubleView ? 2 : 1); i++) {
    renderer.setViewport(width * i, 0, width, height);
    renderer.setScissor(width * i, 0, width, height);
    renderer.render(rooms[i].scene, camera);
  }
  dirty = false;
}

export function capture(): HTMLCanvasElement {
  paint();
  const canvas = document.createElement('canvas');
  canvas.width = renderer.domElement.width;
  canvas.height = renderer.domElement.height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#eae8e3';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(renderer.domElement, 0, 0);
  return canvas;
}

renderer.setAnimationLoop((time) => {
  if (orbit.autoRotate) orbit.update(Math.min((time - lastTime) / 1000, 0.1));
  lastTime = time;
  if (dirty) paint();
});

const loader = new GLTFLoader();
// A setup draft that switches to the mannequin can be looked at on it before anything changes.
const figureName = new URLSearchParams(location.search).get('preview') === 'mannequin' ? 'mannequin' : 'portrait';
export const ready = Promise.all(
  [figureName, 'variants'].map((name) => loader.loadAsync('/' + name + '.glb')),
)
  .then((models) => {
    const demo = Boolean(models[0].scene.getObjectByName('Mannequin'));
    for (const room of rooms) {
      for (const model of models) room.add(model.scene, demo);
    }
    if (figure) figure.demo = demo;
    if (looks) show(looks[0], looks[1]);
    byId('loading').hidden = true;
  })
  .catch((e) => {
    byId('loading').textContent = 'Cannot load model. Reload to retry.';
    console.error(e);
  });

/** One fixed pose, outfit, camera and scale, so revisions can be compared. Used by the preview renderer. */
export async function previewPng(next: BodyShape, angle: number, detail?: Likeness): Promise<string> {
  await ready;
  if (!figure?.demo) throw new Error('The generic mannequin is missing');
  setLikeness(detail);
  reshape(next);
  show([0, 5, 8].map((id, i) => ({ id, color: ['#78889c', '#424b58', '#cccac3'][i], pattern: 'Solid', cut: 1, length: 0, size: ['M', '32×32', '10'][i] })));
  frame();
  orbit.target.set(0, 0.96, 0);
  camera.position.set(5.1 * Math.sin(angle), 0.96, 5.1 * Math.cos(angle));
  orbit.update();
  return capture().toDataURL().split(',')[1];
}
