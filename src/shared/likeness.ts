// Approximate likeness: visual offsets from the bundled mannequin, never physical
// measurements. Every control is a fraction, 0 is the mannequin and ±0.15 the limit.

/** Neck and upper torso, which shape how clothes sit. */
export const bodyControls = ['neckWidth', 'neckLength', 'slope', 'upperBack'] as const;
/** Head and face, which can make a preview recognisable. */
export const faceControls = ['headWidth', 'headDepth', 'headHeight', 'jaw', 'nose', 'eyeSpacing', 'mouth'] as const;
export const controls = [...bodyControls, ...faceControls] as const;
export type Likeness = Partial<Record<(typeof controls)[number], number>>;
export const LIMIT = 0.15;

export const hasFace = (likeness: Likeness = {}): boolean => faceControls.some((key) => likeness[key] !== undefined);
export const withoutFace = (likeness: Likeness = {}): Likeness =>
  Object.fromEntries(Object.entries(likeness).filter(([key]) => (bodyControls as readonly string[]).includes(key)));

const fade = (x: number, a: number, b: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const bell = (x: number, centre: number, width: number): number => Math.exp(-(((x - centre) / width) ** 2));

/**
 * One continuous displacement of the upper body, collar and head, so surfaces
 * that meet stay together. Coordinates are mannequin metres from the floor and
 * the centre line: the chin is near 1.52, the eyes 1.63, the top of the head 1.74.
 */
export function displace(x: number, y: number, z: number, likeness: Likeness): [number, number, number] {
  const { headWidth = 0, headHeight = 0, headDepth = 0, jaw = 0, neckWidth = 0, neckLength = 0, slope = 0, upperBack = 0, nose = 0, eyeSpacing, mouth } = likeness;
  const side = Math.abs(x);
  const head = fade(y, 1.515, 1.615);
  const neck = fade(y, 1.39, 1.495) * (1 - fade(y, 1.505, 1.57)) * (1 - fade(side, 0.055, 0.14));
  const shoulder = bell(y, 1.42, 0.09) * fade(side, 0.05, 0.19);
  const front = fade(z, 0.035, 0.083);
  const chin = bell(y, 1.545, 0.042) * front;
  // The mannequin has no features, so placing them adds shallow relief.
  const eyes = eyeSpacing === undefined ? 0 : bell(side, 0.031 * (1 + eyeSpacing), 0.012) * bell(y, 1.631, 0.011) * front;
  const lips = mouth === undefined ? 0 : bell(x, 0, 0.025 * (1 + mouth)) * bell(y, 1.567, 0.007) * front;
  const bridge = bell(x, 0, 0.014) * bell(y, 1.601, 0.026) * front;
  return [
    x * (headWidth * head + neckWidth * neck + jaw * chin),
    neckLength * 0.1 * fade(y, 1.451, 1.54) + headHeight * (y - 1.54) * head - slope * 0.1 * shoulder,
    z * (headDepth * head + neckWidth * neck) + 0.04 * (nose * bridge + jaw * chin) - 0.004 * eyes + 0.003 * lips -
      upperBack * 0.09 * bell(y, 1.36, 0.12) * fade(-z, 0, 0.08),
  ];
}

// ---------- Landmarks marked on a photo ----------

export const guides = {
  body: ['top of the head', 'floor at the heels', 'left shoulder', 'right shoulder', 'left side of the waist', 'right side of the waist', 'left side of the hips', 'right side of the hips', 'left edge of the neck', 'right edge of the neck', 'tip of the chin', 'notch at the base of the neck'],
  face: ['top of the head', 'tip of the chin', 'left temple', 'right temple', 'left jaw corner', 'right jaw corner', 'left pupil', 'right pupil', 'left corner of the mouth', 'right corner of the mouth'],
  side: ['top of the head', 'tip of the chin', 'back of the head', 'brow', 'tip of the nose', 'back of the neck at the collar', 'furthest point of the upper back'],
} as const;
export type Pose = keyof typeof guides;
export interface Point {
  x: number;
  y: number;
}
export interface Fitted {
  /** Silhouette compared with the mannequin, as fractions. */
  silhouette: { shoulders?: number; waist?: number; hip?: number };
  likeness: Likeness;
  /** Controls that reached their limit, so the mannequin cannot match the photo. */
  limited: string[];
}

/** Compares marked points with the same points on the mannequin. Throws what to retake. */
export function fitLandmarks(pose: Pose, points: Point[]): Fitted {
  const retake = (why: string): never => {
    throw new Error(why);
  };
  if (points.length !== guides[pose].length || points.some((p) => !Number.isFinite(p.x + p.y))) retake('Mark every point first.');
  const height = points[1].y - points[0].y;
  if (height < 120) retake(pose === 'body' ? 'The person is too small in this photo. Use a larger one where they fill the frame.' : 'The head is too small in this photo. Move closer.');
  const width = (i: number): number => {
    const a = points[i];
    const b = points[i + 1];
    const span = Math.abs(a.x - b.x);
    const pair = `${guides[pose][i]} and ${guides[pose][i + 1]}`;
    if (span < 3) retake(`The ${pair} are on top of each other. Use a straight-on view and mark them again.`);
    if (Math.abs(a.y - b.y) > span * 0.35) retake(`The ${pair} are far from level. Hold the camera level, stand straight and retake.`);
    return span / height;
  };
  const limited: string[] = [];
  const compare = (name: string, found: number, mannequin: number): number => {
    const ratio = found / mannequin;
    if (!(ratio > 0.45 && ratio < 1.8)) retake(`The ${name} is far from anything expected. Check the points are in order, or retake from a level, straight view.`);
    if (Math.abs(ratio - 1) > LIMIT) limited.push(name);
    return Math.round(Math.max(-LIMIT, Math.min(LIMIT, ratio - 1)) * 1000) / 1000;
  };
  if (pose === 'body') {
    if (points[2].y >= points[4].y || points[4].y >= points[6].y) retake('Shoulders, waist and hips should run from top to bottom. Mark them again.');
    return {
      silhouette: { shoulders: compare('shoulder width', width(2), 0.23), waist: compare('waist', width(4), 0.178), hip: compare('hips', width(6), 0.19) },
      likeness: {
        neckWidth: compare('neck width', width(8), 0.058),
        neckLength: compare('neck length', (points[11].y - points[10].y) / height, 0.04),
        slope: compare('shoulder slope', ((points[2].y + points[3].y) / 2 - (points[8].y + points[9].y) / 2) / height, 0.034),
      },
      limited,
    };
  }
  if (pose === 'face') {
    const face = width(2);
    return {
      silhouette: {},
      likeness: {
        headWidth: compare('head width', face, 0.645),
        jaw: compare('jaw', width(4) / face, 0.8),
        eyeSpacing: compare('eye spacing', width(6) / face, 0.43),
        mouth: compare('mouth width', width(8) / face, 0.34),
      },
      limited,
    };
  }
  const across = (a: number, b: number): number => Math.abs(points[a].x - points[b].x) / height;
  return {
    silhouette: {},
    likeness: {
      headDepth: compare('head depth', across(2, 3), 0.79),
      // The mannequin has no nose, so this is how far one stands out from the brow.
      nose: Math.round(Math.max(-LIMIT, Math.min(LIMIT, (across(4, 3) - 0.088) * 1.5)) * 1000) / 1000,
      upperBack: compare('upper back', across(5, 6), 0.31),
    },
    limited,
  };
}
