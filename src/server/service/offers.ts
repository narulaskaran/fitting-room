// Turn a store page into evidence about one exact variant. Anything short of
// proof is "unknown" with a reason. Never a guess, a page-wide price or a default.
import { type JsonLdNode, jsonLd } from '../product.js';
import { fold } from './schema.js';

export interface Target {
  url: string;
  product_id: string | null;
  variant_id: string | null;
  options: Record<string, string>;
}

export interface Offer {
  product_id: string;
  product_name: string;
  variant_id: string;
  variant_name: string;
  options: Record<string, string>;
  /** Dimensions that matter or were chosen, which the page did not state for this variant. */
  unverified: string[];
  price_minor: number | null;
  currency: string | null;
  in_stock: boolean;
}

export const reasons = {
  no_structured_data: 'The page does not publish an offer for each variant, so it cannot be watched yet.',
  no_identifiers: 'The page gives no identifier that tells this variant apart, so it cannot be watched yet.',
  aggregate_offer: 'The page only gives a price range, not the price of this variant.',
  conditional_offer: 'The price shown has conditions, such as membership or quantity, or the item is not new.',
  ambiguous_variant: 'More than one variant matches. Choose every option, such as size, color and width.',
  variant_not_found: 'The chosen options no longer appear on the page. Check the listing.',
  option_required: 'The page lists another option to choose. Start a new watch that includes it.',
  option_mismatch: 'The page does not confirm these options for one variant. Use the store’s link for the exact variant, or check the options.',
  product_changed: 'The link now leads to a different product. Create a new watch for it.',
  variant_changed: 'The variant behind this link changed. Create a new watch for it.',
  conflicting_offers: 'The page states two different offers for this variant.',
  currency_missing: 'The page does not say which currency the price is in.',
  currency_changed: 'The page shows a different currency from the one this watch compares.',
  price_invalid: 'The price could not be read exactly.',
  stock_missing: 'The page does not say whether this variant is in stock.',
  redirected: 'The store redirected to another site.',
  blocked: 'The store blocks automated checks. Checking by hand still works.',
  rate_limited: 'The store asked for fewer requests. The next check waits longer.',
  not_found: 'The listing is gone.',
  store_error: 'The store had a problem. The next check tries again.',
  disallowed: 'The store asks automated readers not to open this page.',
  unreachable: 'The store could not be reached.',
  timeout: 'The store took too long to respond.',
  unsupported: 'This page type is not supported.',
  interrupted: 'The check did not finish. It will run again.',
} as const;
export type Unknown = keyof typeof reasons;

export class UnknownOffer extends Error {
  reason: Unknown;
  choices?: Array<Record<string, string>>;
  retryAfter?: number;
  constructor(reason: Unknown, extra: { choices?: Array<Record<string, string>>; retryAfter?: number } = {}) {
    super(reason);
    this.reason = reason;
    Object.assign(this, extra);
  }
}

// ISO 4217 currencies whose minor unit is not 1/100.
const exponents: Record<string, number> = {
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0, UGX: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
};

/** Exact decimal to integer minor units. More precision than the currency has is an error, not rounding. */
export function toMinor(price: unknown, currency: string): number {
  const text = typeof price === 'number' ? String(price) : typeof price === 'string' ? price.trim() : '';
  const match = text.match(/^(\d{1,9})(?:\.(\d{1,6}))?$/);
  if (!match) throw new UnknownOffer('price_invalid');
  const digits = exponents[currency] ?? 2;
  const fraction = (match[2] || '').replace(/0+$/, '');
  if (fraction.length > digits) throw new UnknownOffer('price_invalid');
  const minor = Number(match[1] + fraction.padEnd(digits, '0'));
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new UnknownOffer('price_invalid');
  return minor;
}

const list = <T>(v: T | T[] | null | undefined): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const typesOf = (n: JsonLdNode): string[] => list(n['@type'] as string | string[]).map((t) => String(t).replace(/^.*[/:]/, ''));
const named = (v: unknown): string | null => {
  const one = Array.isArray(v) && v.length === 1 ? v[0] : v;
  if (typeof one === 'string' || typeof one === 'number') return String(one).trim() || null;
  if (one && typeof one === 'object' && typeof (one as JsonLdNode).name === 'string') return ((one as JsonLdNode).name as string).trim() || null;
  return null;
};
const lastPart = (v: unknown): string => fold(String(v).replace(/^.*[/#]/, ''));

function optionsOf(node: JsonLdNode): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ['size', 'color', 'material', 'pattern']) {
    const value = named(node[key]);
    if (value) out[key] = value;
  }
  for (const extra of list(node.additionalProperty as JsonLdNode | JsonLdNode[])) {
    const name = named(extra?.name);
    const value = named(extra?.value);
    if (name && value && !out[fold(name)]) out[fold(name)] = value;
  }
  return out;
}

const variantParam = (raw: unknown): string | null => String(raw ?? '').match(/[?&]variant=(\w+)/)?.[1] ?? null;

interface Variant {
  node: JsonLdNode;
  ids: string[];
  id: string;
  name: string;
  options: Record<string, string>;
}

interface Product {
  ids: string[];
  id: string;
  name: string;
  variants: Variant[];
  variesBy: string[];
}

const present = (values: Array<string | null>): string[] => values.filter((v): v is string => Boolean(v));

function variantOf(node: JsonLdNode): Variant {
  const offer = list(node.offers as JsonLdNode | JsonLdNode[])[0];
  const ids = present([
    variantParam(node['@id']), variantParam(node.url), variantParam(offer?.url), named(node.sku), named(offer?.sku),
    named(node.gtin13 ?? node.gtin12 ?? node.gtin14 ?? node.gtin8 ?? node.gtin), named(node.productID), named(node.mpn),
  ]);
  const own = named(node['@id']);
  if (!ids.length && own) ids.push(own);
  return { node, ids, id: ids[0] || '', name: named(node.name) || '', options: optionsOf(node) };
}

/** Product groups and standalone products on the page. */
function products(html: string): Product[] {
  const nodes = jsonLd(html);
  const out: Product[] = [];
  const claimed = new Set<JsonLdNode>();
  for (const node of nodes) {
    if (!typesOf(node).includes('ProductGroup')) continue;
    const ids = present([named(node.productGroupID), named(node['@id']), named(node.sku), named(node.url)]);
    const nested = list(node.hasVariant as JsonLdNode | JsonLdNode[]).filter((v) => v && typeof v === 'object');
    const linked = nodes.filter((n) => {
      const parent = list(n.isVariantOf as JsonLdNode | JsonLdNode[])[0];
      const key = named(n.inProductGroupWithID) || named(parent?.productGroupID) || named(parent?.['@id']);
      return key && ids.includes(key);
    });
    const variants = [...new Set([...nested, ...linked]
      // A bare reference points at a fuller node elsewhere on the page.
      .map((v) => (v.offers || v.name ? v : nodes.find((n) => n !== v && n['@id'] && n['@id'] === v['@id']) || v)))];
    variants.forEach((v) => claimed.add(v));
    claimed.add(node);
    out.push({
      ids, id: ids[0] || '', name: named(node.name) || '',
      variants: variants.map(variantOf),
      variesBy: list(node.variesBy as string | string[]).map(lastPart),
    });
  }
  for (const node of nodes) {
    if (claimed.has(node) || !typesOf(node).some((t) => t === 'Product' || t === 'IndividualProduct')) continue;
    const variant = variantOf(node);
    const id = named(node.productID) || named(node.sku) || named(node.mpn) || named(node['@id']) || named(node.url) || '';
    out.push({ ids: present([...variant.ids, id]), id, name: variant.name, variants: [{ ...variant, id: variant.id || id }], variesBy: [] });
  }
  return out;
}

interface RawOffer {
  price: unknown;
  currency: string | null;
  in_stock: boolean;
}

/** A price only some people get, or only in quantity, is not the price of the item. */
const conditions = ['priceType', 'validForMemberTier', 'eligibleCustomerType', 'eligibleQuantity', 'referenceQuantity', 'membershipPointsEarned'];

function readOffer(variant: Variant): RawOffer {
  const offers = list(variant.node.offers as JsonLdNode | JsonLdNode[]);
  if (!offers.length) throw new UnknownOffer('no_structured_data');
  if (offers.some((o) => typesOf(o).includes('AggregateOffer') || o.lowPrice != null || o.offers)) throw new UnknownOffer('aggregate_offer');
  const read = offers.map((o): RawOffer => {
    const specs = list(o.priceSpecification as JsonLdNode | JsonLdNode[]);
    if (o.price == null && specs.length > 1) throw new UnknownOffer('conflicting_offers');
    const spec = o.price == null ? specs[0] : o;
    if ([o, spec].some((part) => part && conditions.some((key) => part[key] != null))) throw new UnknownOffer('conditional_offer');
    const condition = o.itemCondition ?? variant.node.itemCondition;
    if (condition != null && lastPart(condition) !== 'newcondition') throw new UnknownOffer('conditional_offer');
    const stock = lastPart(o.availability);
    const yes = ['instock', 'limitedavailability', 'onlineonly'].includes(stock);
    const no = ['outofstock', 'soldout', 'discontinued', 'backorder', 'preorder', 'presale', 'instoreonly', 'madetoorder', 'reserved'].includes(stock);
    if (!yes && !no) throw new UnknownOffer('stock_missing');
    const currency = named(spec?.priceCurrency) || named(o.priceCurrency);
    return { price: spec?.price ?? null, currency: currency?.toUpperCase() || null, in_stock: yes };
  });
  if (!read.every((o) => sameOffer(o, read[0]))) throw new UnknownOffer('conflicting_offers');
  return read[0];
}

const sameOffer = (a: RawOffer, b: RawOffer): boolean => String(a.price) === String(b.price) && a.currency === b.currency && a.in_stock === b.in_stock;

const site = (url: string) => new URL(url).hostname.replace(/^www\./, '');

/** Find the target among the page's variants and return its own offer, or throw the reason it is unknown. */
export function findOffer(html: string, finalUrl: string, target: Target): Offer {
  if (site(finalUrl) !== site(target.url)) throw new UnknownOffer('redirected');
  const all = products(html);
  if (!all.length) throw new UnknownOffer('no_structured_data');
  const byId = target.product_id ? all.filter((p) => p.ids.includes(target.product_id!) || p.variants.some((v) => v.ids.includes(target.product_id!))) : all;
  if (!byId.length) throw new UnknownOffer('product_changed');
  const wanted = Object.entries(target.options).map(([k, v]) => [fold(k), fold(v)] as const);
  const own = (v: Variant, key: string) => Object.entries(v.options).find(([k]) => fold(k) === key)?.[1];
  const variantId = target.variant_id || variantParam(target.url);

  // Recommended products also publish structured data. Without an id only a single main product is acceptable.
  const groups = byId.filter((p) => p.variants.length);
  let product: Product;
  if (groups.length === 1) product = groups[0];
  else {
    const path = new URL(target.url).pathname;
    const here = groups.filter((p) => [...p.ids, ...p.variants.flatMap((v) => [named(v.node.url), named(v.node['@id'])])].some((u) => {
      try {
        return u && new URL(u, finalUrl).pathname === path;
      } catch {
        return false;
      }
    }));
    const keyed = variantId ? groups.filter((p) => p.variants.some((v) => v.ids.includes(variantId))) : [];
    const only = keyed.length === 1 ? keyed : here;
    if (only.length !== 1) throw new UnknownOffer(groups.length ? 'ambiguous_variant' : 'no_structured_data');
    product = only[0];
  }

  // A dimension matters if the page says so or if its variants differ in it.
  const dimensions = new Set(product.variesBy);
  for (const key of new Set(product.variants.flatMap((v) => Object.keys(v.options).map(fold)))) {
    if (new Set(product.variants.map((v) => fold(own(v, key)))).size > 1) dimensions.add(key);
  }
  const choices = product.variants.slice(0, 60).map((v) => (Object.keys(v.options).length ? v.options : { variant: v.name }));

  let matches = product.variants;
  if (variantId) {
    matches = matches.filter((v) => v.ids.includes(variantId));
    if (!matches.length) throw new UnknownOffer('variant_not_found', { choices });
  }
  const contradicts = (v: Variant) => wanted.some(([k, value]) => own(v, k) !== undefined && fold(own(v, k)) !== value);
  const proven = (v: Variant) => wanted.every(([k, value]) => fold(own(v, k)) === value);
  if (variantId) {
    if (matches.every(contradicts)) throw new UnknownOffer('option_mismatch', { choices });
    matches = matches.filter((v) => !contradicts(v));
  } else {
    if (product.variants.length > 1 || wanted.length) matches = matches.filter(proven);
    if (!matches.length) throw new UnknownOffer(product.variants.some((v) => !contradicts(v)) ? 'option_mismatch' : 'variant_not_found', { choices });
  }
  // The same variant described twice must agree with itself.
  const found = matches[0];
  const identity = (v: Variant) => v.id + JSON.stringify(Object.entries(v.options).sort());
  if (matches.some((m) => identity(m) !== identity(found))) throw new UnknownOffer('ambiguous_variant', { choices });
  // Every dimension that varies must be chosen, unless the store's own variant id pins it.
  if (!variantId && [...dimensions].some((d) => !wanted.some(([k]) => k === d))) throw new UnknownOffer('option_required', { choices });
  const offers = matches.map(readOffer);
  const [offer] = offers;
  if (!offers.every((o) => sameOffer(o, offer))) throw new UnknownOffer('conflicting_offers');
  const product_id = product.id || product.ids[0] || '';
  if (!product_id || !found.id) throw new UnknownOffer('no_identifiers');
  const unverified = [...new Set([...dimensions, ...wanted.map(([k]) => k)])].filter((d) => own(found, d) === undefined);
  // A sold out variant is a real observation even without a price.
  let price_minor: number | null = null;
  if (offer.in_stock || (offer.price != null && offer.currency)) {
    if (!offer.currency || !/^[A-Z]{3}$/.test(offer.currency)) throw new UnknownOffer('currency_missing');
    price_minor = toMinor(offer.price, offer.currency);
  }
  return {
    product_id, product_name: product.name || found.name,
    variant_id: found.id, variant_name: found.name || product.name, options: found.options, unverified,
    price_minor, currency: offer.currency, in_stock: offer.in_stock,
  };
}
