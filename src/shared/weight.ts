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
