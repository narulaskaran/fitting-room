import { measured } from './fit.js';
import * as T from 'three';
import { GLTFLoader } from './loaders/GLTFLoader.js';
import { OrbitControls } from './controls/OrbitControls.js';

const $ = (id) => document.getElementById(id);
const stage = $('viewport'),
  camera = new T.PerspectiveCamera(25, 1, 0.01, 20);
const renderer = new T.WebGLRenderer({ alpha: true, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
stage.append(renderer.domElement);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.minDistance = 0.5;
orbit.maxDistance = 12;
orbit.minPolarAngle = 0.32;
orbit.maxPolarAngle = 2.36;
orbit.autoRotateSpeed = 1.45;
let dirty = true,
  double = false,
  clay = false,
  distance = 5,
  lastTime = 0;
const shadow = document.createElement('canvas');
shadow.width = shadow.height = 256;
const ctx = shadow.getContext('2d'),
  gradient = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
gradient.addColorStop(0, '#29241e');
gradient.addColorStop(0.42, '#29241e88');
gradient.addColorStop(1, '#29241e00');
ctx.fillStyle = gradient;
ctx.fillRect(0, 0, 256, 256);
const shadowTexture = new T.CanvasTexture(shadow);
const clayMat = new T.MeshStandardMaterial({ color: 0xcdbfb1, roughness: 0.85, side: T.DoubleSide });
const blank = new T.Texture();

// Body proportions as multipliers on the base model, applied to the body and
// everything worn on it. Bands follow typical adult proportions of height.
let shape = { height: 1, shoulders: 1, chest: 1, waist: 1, hip: 1 },
  shapeKey = '',
  figure = null;
function widthAt(t) {
  const { hip, waist, chest, shoulders } = shape;
  const pts = [
    [0.05, 1],
    [0.28, 1 + (hip - 1) * 0.35],
    [0.46, 1 + (hip - 1) * 0.8],
    [0.52, hip],
    [0.62, waist],
    [0.72, chest],
    [0.8, shoulders],
    [0.86, 1],
  ];
  if (t <= pts[0][0]) return 1;
  for (let i = 1; i < pts.length; i++)
    if (t <= pts[i][0]) {
      const [t0, a] = pts[i - 1],
        [t1, b] = pts[i];
      const k = T.MathUtils.smoothstep(t, t0, t1);
      return a + (b - a) * k;
    }
  return 1;
}
function warp(x, y, z, out) {
  if (!figure) return out.set(x, y, z);
  const f = widthAt(y / figure.height);
  return out.set(x * f, y * shape.height, figure.z + (z - figure.z) * f);
}
const point = new T.Vector3();

function fabric(original, group) {
  const mat = original.clone();
  mat.roughness = 0.95;
  const uniforms = {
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
function studio() {
  const scene = new T.Scene(),
    meshes = [];
  const key = new T.DirectionalLight(0xfff5ef, 1.05),
    edge = new T.DirectionalLight(0xf1f6ff, 1.16);
  key.position.set(-3, 5, 5);
  edge.position.set(3, 4, -4);
  const fill = new T.HemisphereLight(0xfffcfa, 0xe8e3df, 2.49);
  scene.add(key, edge, fill);
  function ground(x, z, w, d, opacity) {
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
  function add(model, demo) {
    const obj = model.clone();
    obj.traverse((o) => {
      if (!o.isMesh) return;
      const name = o.userData.name || o.name;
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
      const base = group < 0 ? { mat: o.material } : fabric(o.material, group);
      if (base.mat.map) base.mat.map.anisotropy = 4;
      let positions;
      o.geometry = o.geometry.clone();
      const orig = o.geometry.attributes.position.array.slice();
      if (/^(Crewneck|Sleeve|Trousers)/.test(name)) {
        // The exporter groups the two triangle windings into separate
        // halves. Put both triangles of each quad next to one another so a
        // cropped sleeve or shorts hem always ends on a complete row.
        const idx = o.geometry.index.array,
          half = idx.length / 2,
          src = idx.slice();
        for (let i = 0; i < half; i += 3) {
          idx.set(src.subarray(i, i + 3), 2 * i);
          idx.set(src.subarray(i + half, i + half + 3), 2 * i + 3);
        }
        positions = o.geometry.attributes.position.array.slice();
      }
      meshes.push({ o, name, group, ...base, positions, orig });
    });
    if (!figure) {
      const box = new T.Box3().setFromObject(obj);
      figure = { height: box.max.y || 1.75, z: (box.min.z + box.max.z) / 2 };
    }
    scene.add(obj);
  }
  const tiles = [{}, {}, {}];
  function update(look) {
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
    const polo = [0, 3].includes(look[0].id),
      short = look[0].id >= 2,
      shorts = look[1].id === 7;
    for (const { o, name, group, mat, uniforms: u, positions, orig } of meshes) {
      o.material = clay ? clayMat : mat;
      if (!positions && o.userData.shapeState !== shapeKey) {
        o.userData.shapeState = shapeKey;
        const attr = o.geometry.attributes.position;
        for (let j = 0; j < orig.length; j += 3) {
          warp(orig[j], orig[j + 1], orig[j + 2], point);
          attr.setXYZ(j / 3, point.x, point.y, point.z);
        }
        attr.needsUpdate = true;
        o.geometry.computeVertexNormals();
        o.geometry.computeBoundingSphere();
      }
      if (/^(Collar|Placket|Button)/.test(name)) o.visible = polo;
      if (name.startsWith('Leg')) o.visible = shorts;
      if (name.startsWith('Forearm')) o.visible = short;
      if (group < 0) continue;
      const item = look[group],
        sole = name.startsWith('Outsole');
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
      const geo = o.geometry,
        attr = geo.attributes.position;
      const sleeve = name.startsWith('Sleeve');
      const fit = item.cut - 1;
      const bias =
        group === 0
          ? (['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'].indexOf(item.size) - 3) * 0.04
          : shorts
            ? (['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'].indexOf(item.size) - 2) * 0.05
            : (parseFloat(item.size) - 34) * 0.014;
      const [widthDelta, second, third] = ratios[group];
      const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
      const ease = clamp(widthDelta ?? fit * 0.065 + (Number.isFinite(bias) ? bias : 0), -0.125, 0.18);
      const hem =
        group === 0
          ? clamp(third ?? 0, -0.055, 0.075) * 0.54 + (item.length || 0) * 0.006
          : clamp(second ?? (Number(item.size.split('×')[1] || 34) - 34) * 0.011, -0.055, 0.029);
      const smooth = T.MathUtils.smoothstep;
      let limit = Infinity;
      if (sleeve && short) limit = 6 * 64 * 34;
      if (group === 1 && shorts)
        limit = 6 * 80 * (56 + Math.round((item.length || 0) * 2 + clamp(second ?? 0, -0.25, 0.25) * 19));
      geo.setDrawRange(0, limit);
      for (let j = 0; j < positions.length; j += 3) {
        let x = positions[j],
          y = positions[j + 1],
          z = positions[j + 2];
        const row = -y / 0.0014625 + 162,
          sign = Math.sign(x);
        if (group === 0) {
          if (sleeve) {
            const f = smooth(row, 260, 355) * (1 - smooth(row, 475, 590));
            const width = short ? Math.max(0.045, ease) : ease;
            x += (x - sign * 0.202) * width * 1.5 * f;
            z += (z + 0.045) * width * f;
          } else {
            const f = smooth(row, 235, 335) * (1 - 0.75 * smooth(row, 500, 595));
            x *=
              1 +
              ease * f +
              clamp(second ?? 0, -0.055, 0.055) * smooth(row, 230, 268) * (1 - smooth(row, 275, 355));
            z *= 1 + ease * f;
            y -= clamp(hem, -0.026, 0.035) * smooth(row, 370, 605);
          }
        } else {
          const f = smooth(row, 690, 842);
          const leg = clamp(third ?? ease, -0.07, 0.24);
          const amount = (shorts ? Math.max(0.035, leg) : leg) + [0, 0.13, 0.33, 0.07][item.id - 4];
          x += (x - sign * (0.095 + 0.025 * smooth(row, 715, 1050))) * amount * f;
          z += (z + 0.023) * amount * f * 0.84;
          if (!shorts) y -= hem * smooth(row, 824, 1148);
        }
        warp(x, y, z, point);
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
let looks = [];
export function show(a, b) {
  looks = [a, b];
  rooms[0].update(a);
  if (b) rooms[1].update(b);
  if (double !== Boolean(b)) {
    double = !!b;
    resize();
  }
}
export function reshape(next) {
  shape = { ...shape, ...next };
  shapeKey = Object.values(shape).join('/');
  if (looks.length) show(...looks);
}
export const isDemo = () => figure?.demo;
export function rotate(on) {
  orbit.autoRotate = on;
  $('spin').setAttribute('aria-pressed', on);
}
export function frame(view = 'full') {
  rotate(false);
  const [height, dist] =
    view === 'top'
      ? [1.29, 2.38]
      : view === 'bottom'
        ? [0.53, 2.8]
        : view === 'face'
          ? [1.57, 1.27]
          : [0.856, distance];
  orbit.target.set(0, height, 0);
  camera.position.set(
    0,
    height + 0.067 * dist,
    Math.max(dist, (view === 'face' ? 0.61 : 1.39) / camera.aspect),
  );
  orbit.update();
  dirty = true;
}
function resize() {
  const w = stage.clientWidth,
    h = stage.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h);
  camera.aspect = w / h / (double ? 2 : 1);
  camera.updateProjectionMatrix();
  distance = Math.max(4.36, 1.43 / camera.aspect);
  frame();
}
new ResizeObserver(resize).observe(stage);
orbit.addEventListener('change', () => (dirty = true));
orbit.addEventListener('start', () => rotate(false));
$('spin').onclick = () => rotate(!orbit.autoRotate);
$('clay').onclick = () => {
  clay = !clay;
  $('clay').setAttribute('aria-pressed', clay);
  show(...looks);
};
for (const [id, factor] of [
  ['in', 0.82],
  ['out', 1.22],
]) {
  $(id).onclick = () => {
    camera.position.sub(orbit.target).multiplyScalar(factor).add(orbit.target);
    orbit.update();
  };
}
function paint() {
  const width = stage.clientWidth / (double ? 2 : 1),
    height = stage.clientHeight;
  renderer.setScissorTest(true);
  for (let i = 0; i < (double ? 2 : 1); i++) {
    renderer.setViewport(width * i, 0, width, height);
    renderer.setScissor(width * i, 0, width, height);
    renderer.render(rooms[i].scene, camera);
  }
  dirty = false;
}
export function capture() {
  paint();
  const canvas = document.createElement('canvas');
  canvas.width = renderer.domElement.width;
  canvas.height = renderer.domElement.height;
  const ctx = canvas.getContext('2d');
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
export const ready = Promise.all(
  ['portrait', 'variants'].map((name) => loader.loadAsync('/' + name + '.glb')),
)
  .then((models) => {
    for (const room of rooms)
      for (const model of models) room.add(model.scene, !!models[0].scene.getObjectByName('Mannequin'));
    figure.demo = !!models[0].scene.getObjectByName('Mannequin');
    if (looks.length) show(...looks);
    $('loading').hidden = true;
  })
  .catch((e) => {
    $('loading').textContent = 'Cannot load model. Reload to retry.';
    console.error(e);
  });
