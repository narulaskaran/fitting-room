import type { BodyShape } from './types.js';

// Visual approximation at fixed height. Distribute a change in cross-sectional
// area mostly around the waist. This never feeds the sizing or fit models.
export function previewShape(base: BodyShape, current: number, target: number): BodyShape {
  const ratio = target / current;
  if (!(current > 0 && target > 0 && Number.isFinite(ratio))) return base;
  const delta = Math.sqrt(Math.max(0.75, Math.min(1.25, ratio))) - 1;
  return {
    height: base.height,
    shoulders: base.shoulders * (1 + delta * 0.3),
    chest: base.chest * (1 + delta * 0.8),
    waist: base.waist * (1 + delta * 1.25),
    hip: base.hip * (1 + delta * 0.9),
  };
}

// Coordinates relative to each mesh: x spans -1 to 1, y rises from the
// bottom, z increases toward the face. Return fractions of mesh dimensions.
export function faceOffset(x: number, y: number, z: number, neck = false): [number, number, number] {
  const fade = (a: number, b: number, v: number) => {
    const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  if (neck) {
    const upper = fade(0.1, 0.65, y);
    return [0.075 * x * upper, 0, 0.055 * upper * fade(0.4, 1, z)];
  }
  const side = fade(0.36, 0.76, Math.abs(x));
  const front = fade(0.36, 0.69, z);
  const cheek = side * front * fade(0.02, 0.26, y) * fade(0.5, 0.31, y);
  const jaw = front * fade(0, 0.12, y) * fade(0.33, 0.14, y);
  const under = fade(0.43, 0.65, z) * fade(0.95, 0.77, z) * fade(0.18, 0, y);
  return [
    x * (0.08 * cheek + 0.085 * jaw * side),
    -0.028 * under - 0.009 * cheek,
    0.033 * cheek + 0.02 * jaw * side + 0.019 * under,
  ];
}
