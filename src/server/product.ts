// Reads a public product page and extracts what the studio needs: name, images,
// sizes, colors, size charts and fit notes. Only public internet addresses are
// contacted, so a pasted link can never reach this machine or the local network.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { escapeHtml } from '../shared/html.js';
import { columnKey, guessShape, looksLikeSize, normalizeChart, parseMeasure } from '../shared/sizing.js';
import type { GuideLink, NormalizedChart, Product } from '../shared/types.js';

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function privateV4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b < 128) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b < 32) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

export function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return !privateV4(ip);
  if (!net.isIPv6(ip)) return false;
  const s = ip.toLowerCase();
  const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return !privateV4(mapped[1]);
  return !(
    s === '::' ||
    s === '::1' ||
    /^f[cd]/.test(s) ||
    /^fe[89ab]/.test(s) ||
    s.startsWith('ff') ||
    s.startsWith('64:ff9b') ||
    s.startsWith('2001:db8')
  );
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address?: string | dns.LookupAddress[],
  family?: number,
) => void;

function safeLookup(hostname: string, options: dns.LookupOptions, cb: LookupCallback): void {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return cb(err);
    const bad = addrs.find((a) => !isPublicAddress(a.address));
    if (bad || !addrs.length) {
      return cb(
        Object.assign(new Error('Only public web addresses can be fetched'), { code: 'EBLOCKED' }),
      );
    }
    if (options?.all) cb(null, addrs);
    else cb(null, addrs[0].address, addrs[0].family);
  });
}

export class FetchError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export function checkUrl(raw: unknown): URL {
  let url: URL;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new FetchError('That does not look like a web link.');
  }
  if (!/^https?:$/.test(url.protocol)) throw new FetchError('Use a link beginning with https://');
  if (url.username || url.password) throw new FetchError('Links with credentials are not supported.');
  if (url.port && !['80', '443'].includes(url.port)) {
    throw new FetchError('Only standard web ports are supported.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !isPublicAddress(host)) {
    throw new FetchError('Only public web addresses can be fetched.');
  }
  return url;
}

export interface SafeGetOptions {
  accept?: string;
  maxBytes?: number;
  timeout?: number;
  hops?: number;
}

export interface SafeGetResponse {
  status: number;
  url: string;
  type: string;
  body: Buffer;
}

// GET with redirects, size limit, decompression and public-address enforcement.
export function safeGet(
  raw: unknown,
  {
    accept = 'text/html,application/xhtml+xml,*/*;q=0.8',
    maxBytes = 6e6,
    timeout = 15000,
    hops = 5,
  }: SafeGetOptions = {},
): Promise<SafeGetResponse> {
  const url = checkUrl(raw);
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(
      url,
      {
        lookup: safeLookup as unknown as net.LookupFunction,
        timeout,
        headers: {
          'User-Agent': UA,
          Accept: accept,
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept-Encoding': 'gzip, deflate, br',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (!hops) return reject(new FetchError('Too many redirects.'));
          try {
            const next = new URL(res.headers.location, url).href;
            return resolve(safeGet(next, { accept, maxBytes, timeout, hops: hops - 1 }));
          } catch (e) {
            return reject(e);
          }
        }
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        const stream =
          enc === 'gzip'
            ? res.pipe(zlib.createGunzip())
            : enc === 'br'
              ? res.pipe(zlib.createBrotliDecompress())
              : enc === 'deflate'
                ? res.pipe(zlib.createInflate())
                : res;
        const chunks: Buffer[] = [];
        let size = 0;
        stream.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            req.destroy();
            reject(new FetchError('The page is too large.'));
          } else {
            chunks.push(chunk);
          }
        });
        stream.on('end', () =>
          resolve({
            status,
            url: url.href,
            type: String(res.headers['content-type'] || ''),
            body: Buffer.concat(chunks),
          }),
        );
        stream.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new FetchError('The store took too long to respond.')));
    req.on('error', (e: NodeJS.ErrnoException) =>
      reject(
        e.code === 'EBLOCKED'
          ? new FetchError(e.message)
          : e instanceof FetchError
            ? e
            : new FetchError('Could not reach the store (' + (e.code || e.message) + ').'),
      ),
    );
  });
}

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  thinsp: ' ',
  ensp: ' ',
  emsp: ' ',
  ndash: '–',
  mdash: '—',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  frac18: '⅛',
  frac38: '⅜',
  frac58: '⅝',
  frac78: '⅞',
  frac13: '⅓',
  frac23: '⅔',
  times: '×',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  hellip: '…',
  deg: '°',
  prime: '′',
  Prime: '″',
  reg: '®',
  trade: '™',
  copy: '©',
  middot: '·',
  bull: '•',
};

export const decode = (s: unknown): string =>
  String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (m, e: string) =>
    e[0] === '#'
      ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1))
      : (entities[e] ?? m),
  );

const strip = (html: string): string =>
  decode(
    html
      .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr|section|dd|dt)>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();

const attr = (tag: string, name: string): string | null => {
  const m = tag.match(new RegExp('\\b' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i'));
  return m ? decode(m[2] ?? m[3] ?? m[4]) : null;
};

function metaTags(html: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (
      attr(m[0], 'property') ||
      attr(m[0], 'name') ||
      attr(m[0], 'itemprop') ||
      ''
    ).toLowerCase();
    const content = attr(m[0], 'content');
    if (!key || content == null) continue;
    (out[key] ??= []).push(content);
  }
  return out;
}

type JsonLdNode = Record<string, unknown>;

function jsonLd(html: string): JsonLdNode[] {
  const found: JsonLdNode[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const obj = node as JsonLdNode;
    const rawType = obj['@type'];
    const type = (Array.isArray(rawType) ? rawType : rawType ? [rawType] : []).join(' ');
    if (/Product/.test(type)) found.push(obj);
    if (obj['@graph']) walk(obj['@graph']);
    if (obj.mainEntity) walk(obj.mainEntity);
  };
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walk(JSON.parse(m[1].trim().replace(/[\u0000-\u001f]+/g, ' ')));
    } catch {
      // ignore malformed JSON-LD blocks
    }
  }
  return found;
}

const toArray = <T>(v: T | T[] | null | undefined): T[] =>
  v == null ? [] : Array.isArray(v) ? v : [v];

const asImages = (v: unknown): string[] =>
  toArray(v)
    .map((x) => {
      if (typeof x === 'string') return x;
      if (x && typeof x === 'object') {
        const obj = x as Record<string, unknown>;
        return obj.url || obj.contentUrl || obj.src;
      }
      return null;
    })
    .filter((x): x is string => typeof x === 'string');

interface ExtractedLd {
  name?: string;
  brand?: string;
  description?: string;
  sku?: string;
  material?: string | null;
  price?: string | number;
  currency?: string;
  images: string[];
  sizes: string[];
  colors: string[];
}

function fromLd(nodes: JsonLdNode[]): ExtractedLd {
  const p: ExtractedLd = { images: [], sizes: [], colors: [] };
  for (const n of nodes) {
    p.name ||= typeof n.name === 'string' ? n.name : undefined;
    const brandObj = n.brand as { name?: string } | string | undefined;
    p.brand ||= typeof brandObj === 'string' ? brandObj : brandObj?.name;
    p.description ||= typeof n.description === 'string' ? n.description : undefined;
    p.sku ||= (n.sku || n.productGroupID || n.mpn) as string | undefined;
    p.material ||= typeof n.material === 'string' ? n.material : null;
    if (typeof n.color === 'string') p.colors.push(n.color);
    if (n.size) {
      p.sizes.push(
        ...toArray(n.size)
          .map((s) => (typeof s === 'string' ? s : (s as { name?: string })?.name))
          .filter((s): s is string => Boolean(s)),
      );
    }
    p.images.push(...asImages(n.image));
    const offer = toArray(n.offers)[0] as Record<string, unknown> | undefined;
    const o = (offer?.offers ? toArray(offer.offers)[0] : offer) as Record<string, unknown> | undefined;
    if (o && !p.price) {
      p.price = (o.price ?? o.lowPrice ?? offer?.lowPrice) as string | number | undefined;
      p.currency = (o.priceCurrency || offer?.priceCurrency) as string | undefined;
    }
    for (const v of toArray(n.hasVariant) as JsonLdNode[]) {
      if (v.size) {
        p.sizes.push(
          ...toArray(v.size)
            .map((s) => (typeof s === 'string' ? s : (s as { name?: string })?.name))
            .filter((s): s is string => Boolean(s)),
        );
      }
      if (typeof v.color === 'string') p.colors.push(v.color);
      p.images.push(...asImages(v.image).slice(0, 1));
      const vo = toArray(v.offers)[0] as Record<string, unknown> | undefined;
      if (vo && !p.price) {
        p.price = vo.price as string | number | undefined;
        p.currency = vo.priceCurrency as string | undefined;
      }
    }
  }
  return p;
}

interface ShopifyProduct {
  name?: string;
  brand?: string;
  type?: string;
  tags?: string[];
  description: string;
  images: string[];
  sizes: string[];
  colors: string[];
  price: string | null;
}

async function shopify(url: URL, html: string): Promise<ShopifyProduct | null> {
  const m = url.pathname.match(/\/products\/([^/?#.]+)/);
  if (!m || !/shopify|cdn\.shopify\.com|\/cdn\/shop\//i.test(html)) return null;
  try {
    const r = await safeGet(new URL('/products/' + m[1] + '.js', url).href, {
      accept: 'application/json',
      maxBytes: 3e6,
    });
    if (r.status !== 200) return null;
    const j = JSON.parse(r.body.toString('utf8')) as {
      title?: string;
      vendor?: string;
      type?: string;
      tags?: string[];
      description?: string;
      images?: string[];
      options?: Array<{ name?: string; values?: string[] } | string>;
      price?: number | null;
    };
    const opt = (re: RegExp): string[] => {
      const found = j.options?.find((o) => re.test(typeof o === 'string' ? o : o.name || ''));
      return found && typeof found !== 'string' ? found.values || [] : [];
    };
    return {
      name: j.title,
      brand: j.vendor,
      type: j.type,
      tags: j.tags,
      description: strip(j.description || ''),
      images: (j.images || []).map((s) => (s.startsWith('//') ? 'https:' + s : s)),
      sizes: opt(/size|waist|fit/i),
      colors: opt(/colou?r/i),
      price: j.price != null ? (j.price / 100).toFixed(2) : null,
    };
  } catch {
    return null;
  }
}

export interface HtmlTable {
  rows: string[][];
  context: string;
}

const cellText = (html: string): string => strip(html).replace(/\s+/g, ' ').trim();

export function tables(html: string): HtmlTable[] {
  const out: HtmlTable[] = [];
  for (const m of html.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    const rows = [...m[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map((r) =>
      [...r[0].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => cellText(c[1])),
    );
    const cleanRows = rows.filter((r) => r.some(Boolean));
    if (cleanRows.length < 2) continue;
    const idx = m.index ?? 0;
    const before = strip(html.slice(Math.max(0, idx - 1500), idx))
      .split('\n')
      .slice(-3)
      .join(' ')
      .slice(-200);
    const caption = cellText(m[0].match(/<caption[^>]*>([\s\S]*?)<\/caption>/i)?.[1] || '');
    out.push({ rows: cleanRows, context: (caption + ' ' + before).trim() });
  }
  return out;
}

// Turn a size table (sizes in rows or columns) into a chart for normalizeChart.
export function tableToChart(t: HtmlTable): NormalizedChart | null {
  let rows = t.rows;
  // Some tables repeat the title inside the first row.
  while (rows.length > 2 && rows[0].length === 1) rows = rows.slice(1);
  const header = rows[0];
  const measureCount = (cells: string[]): number => cells.filter((c) => columnKey(c)).length;
  const sizeCount = (cells: string[]): number => cells.filter((c) => c && looksLikeSize(c)).length;
  let grid = rows;
  if (measureCount(rows.map((r) => r[0] || '')) > measureCount(header) && sizeCount(header.slice(1)) >= 2) {
    // Transposed: first column lists measurements, header lists sizes.
    grid = header.map((_, j) => rows.map((r) => r[j] ?? ''));
  }
  const head = grid[0];
  if (measureCount(head.slice(1)) < 1) return null;
  const body = grid
    .slice(1)
    .filter((r) => r[0] && looksLikeSize(r[0]) && r.slice(1).some((c) => parseMeasure(c)));
  if (body.length < 2) return null;
  const title =
    t.context.match(
      /(garment|body|product)[^.\n]{0,40}(chart|guide|measurements?)|size (chart|guide)[^.\n]{0,30}/i,
    )?.[0] || t.context.slice(-60);
  return normalizeChart({
    title: (head[0] && !/^size/i.test(head[0]) ? head[0] + ' ' : '') + title,
    columns: head.slice(1),
    rows: body.map((r) => ({ size: r[0], values: r.slice(1) })),
  });
}

// Plain text tables, e.g. pasted from a size guide.
export function textCharts(text: string): NormalizedChart[] {
  const lines = String(text)
    .split(/\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out: NormalizedChart[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cells = lines[i].split(/\t|\s{2,}|\s*\|\s*/).filter(Boolean);
    if (
      cells.length < 2 ||
      cells.filter((c) => columnKey(c)).length < 1 ||
      !/size/i.test(cells[0] + (lines[i - 1] || ''))
    ) {
      continue;
    }
    const rows: string[][] = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const r = lines[j].split(/\t|\s{2,}|\s*\|\s*|\s+(?=\d)/).filter(Boolean);
      if (!looksLikeSize(r[0] || '')) break;
      rows.push(r);
    }
    if (rows.length >= 2) {
      const head = /size/i.test(cells[0]) ? cells : ['Size', ...cells];
      const chart = normalizeChart({
        title: lines[i - 1] || '',
        columns: head.slice(1),
        rows: rows.map((r) => ({ size: r[0], values: r.slice(1) })),
      });
      if (chart) out.push(chart);
      i = j - 1;
    }
  }
  return out;
}

const fitPattern =
  /(runs? (small|large|big|true|narrow|short|long)|true to size|size (up|down)|model (is|wears|wearing)|wearing (a )?size|(slim|regular|relaxed|classic|oversized|boxy|athletic|tailored|straight|tapered|loose|cropped) fit|fit:|fits? (snug|loose|close)|stretch)/i;

function fitNotes(text: string): string[] {
  const notes: string[] = [];
  for (const s of text.split(/(?<=[.!?])\s+|\n/)) {
    const t = s.replace(/^[\s•·*–-]+/, '').trim();
    if (t.length > 8 && t.length < 220 && fitPattern.test(t) && !notes.includes(t)) notes.push(t);
    if (notes.length >= 6) break;
  }
  return notes;
}

function guideLinks(html: string, base: URL): GuideLink[] {
  const links: GuideLink[] = [];
  const baseDomain = base.hostname.split('.').slice(-2).join('.');
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
    const text = cellText(m[2]);
    if (!/size[\s_-]*(guide|chart)|sizing|fit[\s_-]*guide|measure/i.test(m[1] + ' ' + text)) continue;
    try {
      const u = new URL(decode(m[1]), base);
      const same = u.hostname.split('.').slice(-2).join('.') === baseDomain;
      if (/^https?:$/.test(u.protocol) && same && !links.some((l) => l.url === u.href)) {
        links.push({ url: u.href, text: text.slice(0, 60) });
      }
    } catch {
      // ignore invalid URLs
    }
  }
  return links.slice(0, 8);
}

const uniq = (a: Array<string | null | undefined>): string[] => [
  ...new Set(
    a
      .filter((s): s is string => Boolean(s))
      .map((s) => String(s).trim())
      .filter(Boolean),
  ),
];

const absolute = (src: string, base: URL): string | null => {
  try {
    const u = new URL(src.startsWith('//') ? 'https:' + src : src, base);
    return /^https?:$/.test(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
};

// A compact view of the page for the language model.
function digest({
  product,
  title,
  meta,
  text,
  html,
  shop,
}: {
  product: Product;
  title: string;
  meta: Record<string, string[]>;
  text: string;
  html: string;
  shop: ShopifyProduct | null;
}): string {
  const parts = [`URL: ${product.url}`, `Title: ${title}`];
  for (const k of [
    'og:title',
    'og:description',
    'product:price:amount',
    'product:price:currency',
    'og:site_name',
  ]) {
    if (meta[k]) parts.push(`${k}: ${meta[k][0]}`);
  }
  if (shop) {
    parts.push(
      'Shopify product: ' +
        JSON.stringify({
          title: shop.name,
          vendor: shop.brand,
          type: shop.type,
          tags: shop.tags,
          sizes: shop.sizes,
          colors: shop.colors,
        }),
    );
  }
  if (product.sizes.length) parts.push('Sizes offered: ' + product.sizes.join(', '));
  if (product.colors.length) parts.push('Colors: ' + product.colors.join(', '));
  parts.push('Description: ' + product.description);
  const t = tables(html).slice(0, 10);
  if (t.length) {
    parts.push(
      'Tables:\n' +
        t
          .map((x) => `[${x.context.slice(-120)}]\n` + x.rows.map((r) => r.join(' | ')).join('\n'))
          .join('\n\n'),
    );
  }
  const relevant = text
    .split('\n')
    .filter(
      (l) =>
        /size|fit|measure|chest|waist|inseam|model|fabric|material|cotton|wool|stretch|length|sleeve|shoulder|\bcm\b|inch/i.test(
          l,
        ) && l.length < 400,
    );
  parts.push('Relevant page text:\n' + uniq(relevant).join('\n').slice(0, 14000));
  if (product.links.length) {
    parts.push('Size guide links:\n' + product.links.map((l) => `${l.url} (${l.text})`).join('\n'));
  }
  return parts.join('\n\n').slice(0, 40000);
}

// Extract everything we can without a language model.
export async function extract(
  html: string,
  pageUrl: string,
  { follow = true }: { follow?: boolean } = {},
): Promise<Product> {
  const url = new URL(pageUrl);
  const meta = metaTags(html);
  const m1 = (k: string): string | undefined => meta[k]?.[0];
  const ld = fromLd(jsonLd(html));
  const shop = await shopify(url, html);
  const text = strip(html);
  const title = decode(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').trim();
  let charts = tables(html)
    .map(tableToChart)
    .filter((c): c is NormalizedChart => Boolean(c));
  if (!charts.length) charts = textCharts(text);
  const links = guideLinks(html, url);
  const sources = ['page'];
  if (shop) sources.push('Shopify product data');
  if (ld.name) sources.push('structured data');
  if (!charts.length && follow) {
    for (const l of links.slice(0, 2)) {
      try {
        const r = await safeGet(l.url);
        if (r.status !== 200 || !/html/.test(r.type)) continue;
        const h = r.body.toString('utf8');
        charts = tables(h)
          .map(tableToChart)
          .filter((c): c is NormalizedChart => Boolean(c));
        if (!charts.length) charts = textCharts(strip(h));
        if (charts.length) {
          sources.push('size guide page');
          break;
        }
      } catch {
        // ignore failed size-guide fetches
      }
    }
  }

  const name = shop?.name || ld.name || m1('og:title') || m1('twitter:title') || title;
  const images = uniq(
    [
      ...(shop?.images || []),
      ...ld.images,
      ...(meta['og:image'] || []),
      ...(meta['og:image:secure_url'] || []),
      ...(meta['twitter:image'] || []),
    ].map((s) => absolute(s, url)),
  )
    .filter((s) => !/\.svg(\?|$)|logo|icon|sprite|placeholder/i.test(s))
    .slice(0, 16);

  const description = String(
    shop?.description || ld.description || m1('og:description') || m1('description') || '',
  ).slice(0, 1500);

  const rawPrice = shop?.price || ld.price || m1('product:price:amount') || m1('og:price:amount') || null;
  const product: Product = {
    url: url.href,
    site: m1('og:site_name') || url.hostname.replace(/^www\./, ''),
    name:
      shop?.name || ld.name
        ? decode(name).trim()
        : decode(name)
            .replace(/\s+[|–-]\s+[^|–]{2,40}$/, '')
            .trim() || decode(name).trim(),
    brand: shop?.brand || ld.brand || m1('product:brand') || m1('og:site_name') || '',
    price: rawPrice != null ? String(rawPrice) : null,
    currency: ld.currency || m1('product:price:currency') || m1('og:price:currency') || null,
    images,
    sizes: uniq([...(shop?.sizes || []), ...ld.sizes]).slice(0, 40),
    colors: uniq([...(shop?.colors || []), ...ld.colors]).slice(0, 30),
    material:
      ld.material ||
      ((description + '\n' + text).match(
        /\b\d{1,3}\s?% (?:organic |recycled |pima |supima |merino |extra-fine )?(?:cotton|wool|linen|polyester|nylon|polyamide|elastane|spandex|lycra|lyocell|tencel|cashmere|silk|viscose|rayon|modal|hemp|leather|acrylic)(?:,? (?:and )?\d{1,3}\s?% [a-z ]{3,20}?(?=[,.\n]|$))*/i,
      )?.[0] ??
        ''),
    description,
    fitNotes: fitNotes(description + '\n' + text),
    charts,
    sources,
    links,
  };

  // Most specific text first: the product name beats tags and descriptions.
  for (const t of [
    product.name,
    shop?.type,
    m1('og:title'),
    title,
    (shop?.tags || []).join(' '),
    description.slice(0, 300),
  ]) {
    product.shape = guessShape(t);
    if (product.shape != null) break;
  }
  product.digest = digest({ product, title, meta, text, html, shop });
  return product;
}

export async function readProduct(
  link: unknown,
  { text, onStep = () => {} }: { text?: string; onStep?: (step: string) => void } = {},
): Promise<Product> {
  const url = checkUrl(link);
  if (text) {
    onStep('Reading the text you pasted');
    const html = '<title></title><body>' + escapeHtml(text).replace(/\n/g, '<br>') + '</body>';
    const p = await extract(html, url.href, { follow: false });
    p.sources = ['pasted text'];
    p.name = '';
    return p;
  }
  onStep('Opening ' + url.hostname.replace(/^www\./, ''));
  const r = await safeGet(url.href);
  if (r.status === 403 || r.status === 429 || r.status === 503) {
    throw new FetchError(
      `${url.hostname} blocks automated readers (HTTP ${r.status}). Paste the size chart text instead, or use a screenshot.`,
      r.status,
    );
  }
  if (r.status >= 400) throw new FetchError(`The store returned HTTP ${r.status} for that link.`, r.status);
  if (!/html|xml/.test(r.type)) throw new FetchError('That link is not a web page.');
  onStep('Looking for photos, sizes and the size chart');
  const p = await extract(r.body.toString('utf8'), r.url);
  if (!p.images.length && !p.name) {
    throw new FetchError(
      'The page did not include product details. It may need a browser to load. Paste the size chart text instead.',
    );
  }
  return p;
}
