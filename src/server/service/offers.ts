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
  price_minor: number | null;
  currency: string | null;
  in_stock: boolean;
}

export const reasons = {
  no_structured_data: 'The page does not publish an offer for each variant, so it cannot be watched yet.',
  no_identifiers: 'The page gives no identifier that tells this variant apart, so it cannot be watched yet.',
  aggregate_offer: 'The page only gives a price range, not the price of this variant.',
  conditional_offer: 'The price shown has conditions, such as membership or quantity, or the item is not new.',
  price_expired: 'The price the page states is not valid today.',
  market_mismatch: 'The page states an offer for a different market or region.',
  conflicting_target: 'The link and the chosen variant identifier disagree. Retire this watch and create one with a single variant.',
  conflicting_identity: 'The page gives conflicting identifiers or options for a variant.',
  ambiguous_variant: 'More than one variant matches. Choose every option, such as size, color and width.',
  variant_not_found: 'The chosen options no longer appear on the page. Check the listing.',
  option_required: 'The page lists another option to choose. Start a new watch that includes it.',
  option_mismatch: 'The page does not state every chosen or offered option for this variant. Check the options and the listing.',
  product_changed: 'The link now leads to a different product. Create a new watch for it.',
  variant_changed: 'The variant behind this link changed. Create a new watch for it.',
  conflicting_offers: 'The page states two different offers for this variant.',
  currency_missing: 'The page does not say which currency the price is in.',
  currency_changed: 'The page shows a different currency from the one this watch compares.',
  price_invalid: 'The price could not be read exactly.',
  stock_missing: 'The page does not say plainly whether this variant is in stock.',
  redirected: 'The store redirected to another page or market. If the listing moved, update the item’s link and start a new watch.',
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

const alias = (name: string): string => (fold(name) === 'colour' ? 'color' : fold(name));
const distinct = (values: Array<string | null>): number => new Set(values.filter(Boolean).map((v) => fold(v))).size;

/** Every value a link gives for `variant`, resolved against the page when relative. */
export function variantParams(raw: unknown, base: string): string[] {
  if (typeof raw !== 'string') return [];
  try {
    return new URL(raw, base).searchParams.getAll('variant').filter(Boolean);
  } catch {
    return [];
  }
}

/** Stated options, and whether the page says two different things about one of them. */
function optionsOf(node: JsonLdNode): { options: Record<string, string>; conflict: boolean } {
  const options: Record<string, string> = {};
  let conflict = false;
  const state = (name: string, value: string) => {
    const key = alias(name);
    if (options[key] === undefined) options[key] = value;
    else if (fold(options[key]) !== fold(value)) conflict = true;
  };
  for (const key of ['size', 'color', 'material', 'pattern']) {
    const value = named(node[key]);
    if (value) state(key, value);
  }
  for (const extra of list(node.additionalProperty as JsonLdNode | JsonLdNode[])) {
    const name = named(extra?.name);
    const value = named(extra?.value);
    if (name && value) state(name, value);
  }
  return { options, conflict };
}

interface Variant {
  node: JsonLdNode;
  ids: string[];
  /** What the variant's own links say `variant` is. */
  params: string[];
  name: string;
  options: Record<string, string>;
  conflict: boolean;
}

interface Product {
  ids: string[];
  name: string;
  variants: Variant[];
  variesBy: string[];
}

const present = (values: Array<string | null>): string[] => values.filter((v): v is string => Boolean(v));

function variantOf(node: JsonLdNode, base: string): Variant {
  const offers = list(node.offers as JsonLdNode | JsonLdNode[]);
  const links = [node['@id'], node.url, ...offers.map((o) => o.url)].map((link) => variantParams(link, base));
  const params = links.flat();
  const skus = [named(node.sku), ...offers.map((o) => named(o.sku))];
  const ids = present([
    ...params, ...skus, named(node.gtin13 ?? node.gtin12 ?? node.gtin14 ?? node.gtin8 ?? node.gtin), named(node.productID), named(node.mpn),
  ]);
  const own = named(node['@id']);
  if (!ids.length && own) ids.push(own);
  const stated = optionsOf(node);
  const conflict = stated.conflict || links.some((l) => l.length > 1) || distinct(params) > 1 || distinct(skus) > 1;
  return { node, ids: [...new Set(ids)], params, name: named(node.name) || '', options: stated.options, conflict };
}

/** Product groups and standalone products on the page. */
function products(html: string, base: string): Product[] {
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
    const read = variants.map((v) => {
      const variant = variantOf(v, base);
      const group = named(v.inProductGroupWithID);
      return group && !ids.includes(group) ? { ...variant, conflict: true } : variant;
    });
    out.push({
      // A variant's identifier never stands for the whole product.
      ids: ids.filter((id) => !read.some((v) => v.ids.includes(id))), name: named(node.name) || '',
      variants: read,
      variesBy: list(node.variesBy as string | string[]).map((v) => alias(lastPart(v))),
    });
  }
  for (const node of nodes) {
    if (claimed.has(node) || !typesOf(node).some((t) => t === 'Product' || t === 'IndividualProduct')) continue;
    const variant = variantOf(node, base);
    const id = named(node.productID) || named(node.sku) || named(node.mpn) || named(node['@id']) || named(node.url) || '';
    const ids = variant.ids.length ? variant.ids : present([id]);
    out.push({ ids: present([id, ...ids]), name: variant.name, variants: [{ ...variant, ids }], variesBy: [] });
  }
  return out;
}

interface RawOffer {
  price: unknown;
  currency: string | null;
  in_stock: boolean;
}

/** A price only some people get, or only in quantity, is not the price of the item. */
const conditions = ['validForMemberTier', 'eligibleCustomerType', 'eligibleQuantity', 'referenceQuantity', 'membershipPointsEarned'];
const conditional = (part: JsonLdNode): boolean => conditions.some((key) => part[key] != null);

const DAY = 86_400_000;
function checkDates(part: JsonLdNode, now: number): void {
  for (const [key, ends] of [['priceValidUntil', true], ['validThrough', true], ['validFrom', false]] as const) {
    if (part[key] == null) continue;
    const text = String(part[key]);
    // A bare date lasts through that whole day.
    const at = Date.parse(text) + (ends && /^\d{4}-\d{2}-\d{2}$/.test(text) ? DAY : 0);
    if (!Number.isFinite(at) || (ends ? at < now : at > now)) throw new UnknownOffer('price_expired');
  }
}

// ---------- Market ----------

const site = (url: URL) => url.hostname.replace(/^www\./, '');
const localeOf = (url: URL): string => url.pathname.match(/^\/([a-z]{2}(?:[-_][a-z]{2,4})?)(?=\/|$)/i)?.[1].toLowerCase() ?? '';
const marketKeys = ['country', 'currency', 'locale', 'market', 'region', 'lang', 'language'];
const regionOf = (url: URL): string =>
  (url.searchParams.get('country') || url.searchParams.get('region') || localeOf(url).split(/[-_]/)[1] || '').toUpperCase();

/** The same page with the same choices. Tracking parameters may come and go. */
function samePage(target: URL, final: URL): boolean {
  const query = (url: URL) => JSON.stringify([...url.searchParams].filter(([k]) => !/^(utm_|gclid$|fbclid$)/i.test(k)).sort());
  const path = (url: URL) => url.pathname.replace(/\/+$/, '');
  return site(target) === site(final) && path(target) === path(final) && query(target) === query(final);
}

const regionNames = (value: unknown): string[] =>
  list(value as unknown).map((v) => {
    const node = v as JsonLdNode;
    return String((typeof v === 'object' && v ? node.addressCountry ?? node.identifier ?? node.name : v) ?? '').toUpperCase();
  });

function checkMarket(parts: JsonLdNode[], offer: JsonLdNode, target: URL, final: string): void {
  if (typeof offer.url === 'string') {
    let url: URL;
    try {
      url = new URL(offer.url, final);
    } catch {
      throw new UnknownOffer('market_mismatch');
    }
    const other = marketKeys.some((k) => url.searchParams.has(k) && fold(url.searchParams.get(k)) !== fold(target.searchParams.get(k)));
    if (site(url) !== site(target) || localeOf(url) !== localeOf(target) || other) throw new UnknownOffer('market_mismatch');
  }
  const region = regionOf(target);
  for (const part of parts) {
    for (const key of ['eligibleRegion', 'areaServed'] as const) {
      if (part[key] != null && !(region && regionNames(part[key]).includes(region))) throw new UnknownOffer('market_mismatch');
    }
    if (part.ineligibleRegion != null && (!region || regionNames(part.ineligibleRegion).includes(region))) throw new UnknownOffer('market_mismatch');
  }
}

/** The one price an offer states, or the reason its statements cannot be trusted. */
function priceOf(offer: JsonLdNode, specs: JsonLdNode[]): { price: unknown; currency: string | null } {
  if (conditional(offer) || offer.priceType != null) throw new UnknownOffer('conditional_offer');
  // A crossed-out or list price beside the real one is only for comparison.
  const reference = (s: JsonLdNode) => s.priceType != null && ['listprice', 'strikethroughprice'].includes(lastPart(s.priceType));
  const current = specs.filter((s) => !reference(s));
  if (current.some((s) => conditional(s) || (s.priceType != null && lastPart(s.priceType) !== 'saleprice'))) throw new UnknownOffer('conditional_offer');
  if (offer.price == null && specs.length && !current.length) throw new UnknownOffer('conditional_offer');
  const prices = [offer, ...current].filter((p) => p.price != null);
  const currencies = [offer, ...current].map((p) => named(p.priceCurrency)?.toUpperCase()).filter(Boolean);
  if (new Set(prices.map((p) => Number(p.price))).size > 1 || new Set(currencies).size > 1) throw new UnknownOffer('conflicting_offers');
  return { price: prices[0]?.price ?? null, currency: currencies[0] ?? null };
}

function readOffer(variant: Variant, target: URL, final: string, now: number): RawOffer {
  const offers = list(variant.node.offers as JsonLdNode | JsonLdNode[]);
  if (!offers.length) throw new UnknownOffer('no_structured_data');
  if (offers.some((o) => typesOf(o).includes('AggregateOffer') || o.lowPrice != null || o.offers)) throw new UnknownOffer('aggregate_offer');
  const read = offers.map((o): RawOffer => {
    const specs = list(o.priceSpecification as JsonLdNode | JsonLdNode[]);
    for (const part of [o, ...specs]) checkDates(part, now);
    checkMarket([o, ...specs], o, target, final);
    const condition = o.itemCondition ?? variant.node.itemCondition;
    if (condition != null && lastPart(condition) !== 'newcondition') throw new UnknownOffer('conditional_offer');
    // Where something is sold says nothing about whether it is in stock.
    const stock = lastPart(o.availability);
    const yes = ['instock', 'limitedavailability'].includes(stock);
    const no = ['outofstock', 'soldout', 'discontinued'].includes(stock);
    if (!yes && !no) throw new UnknownOffer('stock_missing');
    return { ...priceOf(o, specs), in_stock: yes };
  });
  if (!read.every((o) => sameOffer(o, read[0]))) throw new UnknownOffer('conflicting_offers');
  return read[0];
}

const sameOffer = (a: RawOffer, b: RawOffer): boolean => String(a.price) === String(b.price) && a.currency === b.currency && a.in_stock === b.in_stock;

/** Find the target among the page's variants and return its own offer, or throw the reason it is unknown. */
export function findOffer(html: string, finalUrl: string, target: Target, now = Date.now()): Offer {
  const asked = new URL(target.url);
  if (!samePage(asked, new URL(finalUrl))) throw new UnknownOffer('redirected');
  const params = variantParams(target.url, finalUrl);
  if (params.length > 1 || (params[0] && target.variant_id && params[0] !== target.variant_id)) throw new UnknownOffer('conflicting_target');
  const all = products(html, finalUrl);
  if (!all.length) throw new UnknownOffer('no_structured_data');
  const byId = target.product_id ? all.filter((p) => p.ids.includes(target.product_id!)) : all;
  if (!byId.length) throw new UnknownOffer('product_changed');
  const wanted = Object.entries(target.options).map(([k, v]) => [alias(k), fold(v)] as const);
  const own = (v: Variant, key: string) => Object.entries(v.options).find(([k]) => alias(k) === key)?.[1];
  const linked = params[0];
  const variantId = target.variant_id || linked;
  // A link's `variant` means the variant's own link where the page has one, never some other code that looks like it.
  const linksTo = (v: Variant) => (!target.variant_id || v.ids.includes(target.variant_id)) && (!linked || (v.params.length ? v.params : v.ids).includes(linked));

  // Recommended products also publish structured data. Without an id only a single main product is acceptable.
  const groups = byId.filter((p) => p.variants.length);
  let product: Product;
  if (groups.length === 1) product = groups[0];
  else {
    const here = groups.filter((p) => [...p.ids, ...p.variants.flatMap((v) => [named(v.node.url), named(v.node['@id'])])].some((u) => {
      try {
        return u && new URL(u, finalUrl).pathname === asked.pathname;
      } catch {
        return false;
      }
    }));
    const keyed = variantId ? groups.filter((p) => p.variants.some((v) => v.ids.includes(variantId))) : [];
    const only = keyed.length === 1 ? keyed : here;
    if (only.length !== 1) throw new UnknownOffer(groups.length ? 'ambiguous_variant' : 'no_structured_data');
    product = only[0];
  }
  if (product.variants.some((v) => v.conflict)) throw new UnknownOffer('conflicting_identity');

  // A dimension matters if the page says so or if its variants differ in it.
  const dimensions = new Set(product.variesBy);
  for (const key of new Set(product.variants.flatMap((v) => Object.keys(v.options).map(alias)))) {
    if (new Set(product.variants.map((v) => fold(own(v, key)))).size > 1) dimensions.add(key);
  }
  const choices = product.variants.slice(0, 60).map((v) => (Object.keys(v.options).length ? v.options : { variant: v.name }));
  // The same variant described twice must agree with itself.
  const key = (v: Variant) => JSON.stringify([v.ids[0], Object.entries(v.options).map(([k, value]) => [k, fold(value)]).sort()]);
  const single = (found: Variant[]) => {
    if (found.some((v) => key(v) !== key(found[0]))) throw new UnknownOffer('ambiguous_variant', { choices });
  };

  let matches = product.variants;
  if (variantId) {
    matches = matches.filter(linksTo);
    if (!matches.length) throw new UnknownOffer('variant_not_found', { choices });
    single(matches);
  }
  // Every requested option must be stated. An identifier does not stand in for one.
  const proven = matches.filter((v) => wanted.every(([k, value]) => fold(own(v, k)) === value));
  if (!proven.length) {
    const possible = matches.some((v) => wanted.every(([k, value]) => own(v, k) === undefined || fold(own(v, k)) === value));
    throw new UnknownOffer(variantId || possible ? 'option_mismatch' : 'variant_not_found', { choices });
  }
  matches = proven;
  single(matches);
  const found = matches[0];
  // Every dimension that varies must be chosen, unless the store's own variant id pins it.
  if (!variantId && [...dimensions].some((d) => !wanted.some(([k]) => k === d))) throw new UnknownOffer('option_required', { choices });
  if ([...dimensions].some((d) => own(found, d) === undefined)) throw new UnknownOffer('option_mismatch', { choices });
  const offers = matches.map((v) => readOffer(v, asked, finalUrl, now));
  const [offer] = offers;
  if (!offers.every((o) => sameOffer(o, offer))) throw new UnknownOffer('conflicting_offers');
  const product_id = product.ids[0] || '';
  // Only an identifier no sibling shares can pin this variant.
  const variant_id = found.ids.find((id) => product.variants.every((v) => key(v) === key(found) || !v.ids.includes(id)));
  if (!product_id || !variant_id) throw new UnknownOffer('no_identifiers');
  // A sold out variant is a real observation even without a price.
  let price_minor: number | null = null;
  if (offer.in_stock || (offer.price != null && offer.currency)) {
    if (!offer.currency || !/^[A-Z]{3}$/.test(offer.currency)) throw new UnknownOffer('currency_missing');
    price_minor = toMinor(offer.price, offer.currency);
  }
  return {
    product_id, product_name: product.name || found.name,
    variant_id, variant_name: found.name || product.name, options: found.options,
    price_minor, currency: offer.currency, in_stock: offer.in_stock,
  };
}
