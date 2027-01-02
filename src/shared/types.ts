export type GarmentCategory = 'tops' | 'pants' | 'shorts' | 'shoes' | 'other';
export type FitPreference = 'fitted' | 'regular' | 'relaxed';
export type Confidence = 'high' | 'medium' | 'low';
export type MeasureUnit = 'in' | 'cm';
export type PatternName = 'Solid' | 'Stripe' | 'Check' | 'Fabric' | 'Print' | 'Front';
export type AiMode = 'codex' | 'claude' | 'api';

export type BodyFieldKey =
  | 'height'
  | 'chest'
  | 'waist'
  | 'hip'
  | 'inseam'
  | 'foot'
  | 'footWidth';

export type ColumnKey =
  | BodyFieldKey
  | 'shoulders'
  | 'sleeve'
  | 'thigh'
  | 'rise'
  | 'neck'
  | 'weight'
  | 'length';

export type MeasureRange = [number, number];

export interface RawChartRow {
  size?: string;
  values?: Array<string | number | null | undefined>;
}

export interface RawChart {
  title?: string;
  kind?: 'body' | 'garment';
  unit?: MeasureUnit;
  columns?: string[];
  rows?: RawChartRow[];
}

export interface ChartColumn {
  label: string;
  key: ColumnKey | null;
  unit?: MeasureUnit;
  flat?: boolean;
  estimated?: boolean;
}

export interface NormalizedChartRow {
  size: string;
  values: Array<MeasureRange | null>;
}

export interface NormalizedChart {
  title: string;
  kind: 'body' | 'garment';
  generic?: boolean;
  columns: ChartColumn[];
  rows: NormalizedChartRow[];
}

export interface StyleFlag {
  kind: 'fit' | 'fabric' | 'color' | 'price' | 'cut';
  tone: 'good' | 'risk' | 'neutral';
  note: string;
}

export interface StyleCheck {
  match: 'good' | 'mixed' | 'poor';
  flags: StyleFlag[];
  summary: string;
}

export interface GuideLink {
  url: string;
  text: string;
}

export interface Product {
  url: string;
  site: string;
  name: string;
  brand: string;
  price: string | null;
  currency: string | null;
  images: string[];
  sizes: string[];
  colors: string[];
  material: string;
  description: string;
  fitNotes: string[];
  charts: NormalizedChart[];
  sources: string[];
  links: GuideLink[];
  shape?: number | null;
  colorName?: string;
  colorHex?: string;
  style?: StyleCheck;
  ai?: AiMode;
  warnings?: string[];
  digest?: string;
}

export interface StoredProduct extends Omit<Product, 'warnings' | 'digest'> {
  pic: string | null;
  savedAt: number;
  updatedAt: number;
}

export interface ItemProduct extends Omit<Product, 'images' | 'links' | 'warnings' | 'digest'> {
  image: string | null;
}

export interface BrandRule {
  brand: string;
  category: GarmentCategory;
  rule: string;
  confidence: Confidence;
  size: string;
}

export type NotesVerdict = 'liked' | 'mixed' | 'disliked' | 'returned' | 'unconfirmed';

export interface NotesItem {
  brand: string;
  name: string;
  category: GarmentCategory;
  shape: string;
  size: string;
  verdict: NotesVerdict;
  note: string;
}

export interface WishlistItem {
  name: string;
  brand: string;
  url: string;
  size_hint: string;
  note: string;
}

export interface NotesStylePreferences {
  colors: string[];
  fabrics_like: string[];
  fabrics_avoid: string[];
  cuts_like: string[];
  cuts_avoid: string[];
  price_ranges: {
    tops: string;
    bottoms: string;
    shoes: string;
    outerwear: string;
  };
  stores: string[];
}

export interface NotesProfile {
  sizes: {
    tops: string;
    pants: string;
    shorts: string;
    shoes: string;
  };
  brand_rules: BrandRule[];
  items: NotesItem[];
  build_notes: string[];
  style: NotesStylePreferences;
  wishlist: WishlistItem[];
  guardrails: string[];
  hash?: string;
  timestamp?: string;
}

export type ActiveFitHistoryRow = [
  id: number,
  brand: string,
  name: string,
  size: string,
  verdict: string,
  note?: string,
  color?: string,
  sku?: string,
  cut?: number,
  pattern?: string,
  source?: string,
];

/**
 * Legacy tuple format stored in fit.json and tryons:
 * [shapeId, brand, name, size, verdict, note, color?, sku?, cut?, pattern?, source?]
 * Deleted local records are stored as empty tombstones `[]` to preserve indices.
 */
export type FitHistoryRow = [] | ActiveFitHistoryRow;

export function isFitRow(row: FitHistoryRow | undefined): row is ActiveFitHistoryRow {
  return Boolean(row && row.length > 0);
}

export interface ProfileData {
  source?: string;
  items: FitHistoryRow[];
  baseline: string[];
  notes: string[];
  shorts: string;
  defaults?: string[];
  teeTip?: string;
  smallTip?: string;
  baseCount?: number;
  notesTimestamp?: string;
  notesEnabled?: boolean;
  nativeFit?: boolean;
  notesPending?: boolean;
  notesLabel?: string;
  status?: 'updated' | 'unchanged' | 'cached' | 'unavailable';
  brand_rules?: BrandRule[];
  wishlist?: WishlistItem[];
  /** The wishlist comes from the shared list rather than from files. */
  wishlistFromList?: boolean;
  sizes?: NotesProfile['sizes'];
}

export type BodyMeasurements = Partial<Record<ColumnKey, number>>;

export interface BodyShape {
  height: number;
  shoulders: number;
  chest: number;
  waist: number;
  hip: number;
}

export interface SavedShape {
  likeness?: import('./likeness.js').Likeness;
  shape: BodyShape;
  source: 'manual' | 'measurements' | 'fit checks';
  at: number;
}

export interface FitCheckArea {
  area:
    | 'shoulders'
    | 'chest'
    | 'waist'
    | 'hip'
    | 'length'
    | 'sleeves'
    | 'thighs'
    | 'inseam'
    | 'overall';
  fit:
    | 'too tight'
    | 'snug'
    | 'good'
    | 'relaxed'
    | 'too loose'
    | 'too short'
    | 'too long'
    | 'not visible';
  note?: string;
}

export type FitEstimateMeasure = 'height' | 'chest' | 'waist' | 'hip' | 'inseam' | 'shoulders';

export interface FitCheckEstimate {
  measure: FitEstimateMeasure;
  value: number;
  low: number;
  high: number;
  basis?: string;
}

export interface FitCheckResult {
  verdict: 'Fits well' | 'Too small' | 'Too big' | 'Too short' | 'Too long' | 'Mixed fit';
  summary: string;
  areas: FitCheckArea[];
  estimates: FitCheckEstimate[];
  shape: BodyShape;
  size_advice?: string;
  photo_quality?: string;
}

export interface FitCheckRecord {
  id: number;
  item: {
    name: string;
    brand: string;
    id: number;
    size: string;
    url?: string;
  };
  garment: Partial<Record<ColumnKey, number>>;
  result: FitCheckResult;
  photos?: string[];
}

export interface ItemChartRow {
  name: string;
  values: Array<Array<number | null>>;
}

export interface ItemChart {
  mode: 0 | 1;
  unit: MeasureUnit;
  rows: [ItemChartRow[], ItemChartRow[]];
}

export interface LookItem {
  id: number;
  color: string;
  pattern: PatternName;
  cut: number;
  length: number;
  size: string;
  scale?: number;
  name?: string;
  ref?: number;
  tryonRef?: string;
  notesRef?: [string, string];
  pic?: string;
  patch?: string;
  url?: string;
  chart?: ItemChart;
  product?: ItemProduct;
}

export interface SavedLook {
  id: number;
  name: string;
  look: LookItem[];
  pic: string;
}

export interface StoredRefs {
  weightLb?: number;
  body?: Record<string, number | null>;
  pref?: FitPreference;
  unit?: MeasureUnit;
  [favoriteKey: `favorite${number}`]: Record<string, number | null> | undefined;
}

export interface AiStatusDescription {
  mode: AiMode;
  model: string;
  effort: string;
}

export interface StudioStatus {
  ai: AiStatusDescription | null;
  store: boolean;
  message?: string;
}

export interface RecommendationPart {
  key: ColumnKey;
  label: string;
  d?: number;
  range?: MeasureRange;
  v?: number;
  signed?: number;
  room?: number;
  favorite?: boolean;
}

export interface Recommendation {
  reasons: string[];
  missing: BodyFieldKey[];
  method: string | null;
  size: string | null;
  preview: string | null;
  confidence: Confidence;
  alternate: string | null;
  chart?: string;
  ranking: Array<{
    size: string;
    score: number;
    parts: RecommendationPart[];
  }>;
}

export interface BodyEstimateSummary {
  value: number;
  n: number;
  low: number;
  high: number;
}

export interface BodyModelResult {
  values: Partial<Record<BodyFieldKey, number>>;
  sources: Partial<Record<BodyFieldKey, 'entered' | 'fit checks'>>;
  estimates: Partial<Record<string, BodyEstimateSummary>>;
}

export type LearnedEase = Partial<Record<'chest' | 'waist', number>>;
