// What counts as proof of one variant's price. Every page is made up.
import assert from 'node:assert/strict';
import test from 'node:test';
import { robotsDisallow, structuredSource } from '../server/service/checker.js';
import { findOffer, type Target, toMinor, UnknownOffer } from '../server/service/offers.js';
import { group, page, URL_, variant, variants } from './pages.js';

const target = (options: Record<string, string>, extra: Partial<Target> = {}): Target => ({ url: URL_, product_id: null, variant_id: null, options, ...extra });
const unknown = (reason: string) => (e: unknown) => e instanceof UnknownOffer && (assert.equal(e.reason, reason), true);
const proves = (html: string, t: Target, reason: string) => assert.throws(() => findOffer(html, URL_, t), unknown(reason), reason);

test('one exact variant gives its own offer, sold out or not', () => {
  const found = findOffer(page(group(variants)), URL_, target({ Color: 'black', Size: 'M' }));
  assert.deepEqual([found.product_id, found.variant_id, found.price_minor, found.currency, found.in_stock, found.unverified], ['g1', '11', 7500, 'USD', true, []]);
  assert.equal(findOffer(page(group(variants)), URL_, target({ color: 'Black', size: 'L' })).in_stock, false);
  const gone = findOffer(page(group([variant('12', 'Black', 'L', '', 'SoldOut', { price: null })])), URL_, target({ color: 'Black', size: 'L' }));
  assert.deepEqual([gone.price_minor, gone.in_stock], [null, false]);
});

test('anything short of proof is unknown with its own reason', () => {
  const html = page(group(variants));
  const pick = { color: 'Black', size: 'M' };
  proves(html, target({ color: 'Black' }), 'ambiguous_variant');
  proves(html, target({ color: 'White' }), 'option_required');
  proves(html, target({ color: 'Red', size: 'M' }), 'variant_not_found');
  proves(html, target({ color: 'White', size: 'M' }, { variant_id: '11' }), 'option_mismatch');
  proves(html, target({ ...pick, fit: 'Slim' }), 'option_mismatch');
  proves(html, target(pick, { product_id: 'other' }), 'product_changed');
  proves('<p>$10</p>', target({}), 'no_structured_data');
  assert.throws(() => findOffer(html, 'https://elsewhere.example.org/p', target(pick)), unknown('redirected'));

  const one = (offer: object) => page(group([variant('11', 'Black', 'M', '75', 'InStock', offer)]));
  proves(one({ availability: undefined }), target(pick), 'stock_missing');
  proves(one({ priceCurrency: undefined }), target(pick), 'currency_missing');
  proves(one({ price: '7.555' }), target(pick), 'price_invalid');
  proves(one({ '@type': 'AggregateOffer', lowPrice: '10' }), target(pick), 'aggregate_offer');
  proves(one({ validForMemberTier: { name: 'Club' } }), target(pick), 'conditional_offer');
  proves(one({ itemCondition: 'https://schema.org/UsedCondition' }), target(pick), 'conditional_offer');
  const two = variant('11', 'Black', 'M', '75');
  proves(page(group([{ ...two, offers: [two.offers, { ...two.offers, priceCurrency: 'CAD' }] }])), target(pick), 'conflicting_offers');
  proves(page(group([{ ...two, sku: undefined, offers: { ...two.offers, url: URL_ } }])), target(pick), 'no_identifiers');

  // A width the store offers but nobody chose.
  const widths = page(group(['Standard', 'Wide'].map((w, i) => ({ ...variant('2' + i, 'Black', '10', '90'), additionalProperty: { name: 'Width', value: w } }))));
  proves(widths, target({ color: 'Black', size: '10' }), 'ambiguous_variant');
  assert.equal(findOffer(widths, URL_, target({ color: 'Black', size: '10', width: 'wide' })).variant_id, '21');
});

test('money is exact in each currency', () => {
  assert.deepEqual([toMinor('75', 'USD'), toMinor(19.9, 'EUR'), toMinor('1200', 'JPY'), toMinor('1.250', 'KWD')], [7500, 1990, 1200, 1250]);
  for (const [value, currency] of [['12.5', 'JPY'], ['1.001', 'USD'], ['1,200', 'USD'], ['-5', 'USD'], ['0', 'USD'], ['', 'USD']]) {
    assert.throws(() => toMinor(value, currency), unknown('price_invalid'));
  }
});

test('the source obeys the store: robots rules, refusals and retry hints', async () => {
  const robots = 'User-agent: *\nDisallow: /cart\nDisallow: /*?preview=\nAllow: /cart/help\n\nUser-agent: OtherBot\nDisallow: /';
  assert.deepEqual(['/p/tee', '/cart/1', '/cart/help', '/p?preview=1'].map((p) => robotsDisallow(robots, p)), [false, true, false, true]);
  assert.equal(robotsDisallow('User-agent: *\nDisallow: /\n\nUser-agent: FittingRoom\nDisallow: /x', '/p'), false);

  const asked: string[] = [];
  const source = (status: number, body = page(group(variants)), rules = '', retryAfter?: string) =>
    structuredSource(async (url) => {
      asked.push(url);
      return url.endsWith('/robots.txt')
        ? { status: 200, url, type: 'text/plain', body: Buffer.from(rules) }
        : { status, url, type: 'text/html', body: Buffer.from(body), retryAfter };
    });
  const t = target({ color: 'Black', size: 'M' });
  assert.equal((await source(200)(t)).price_minor, 7500);
  asked.length = 0;
  await assert.rejects(source(200, '', 'User-agent: *\nDisallow: /p/')(t), unknown('disallowed'));
  assert.deepEqual(asked, ['https://shop.example.com/robots.txt'], 'a refused page is never requested');
  for (const [status, reason] of [[403, 'blocked'], [404, 'not_found'], [500, 'store_error']] as const) await assert.rejects(source(status)(t), unknown(reason));
  await assert.rejects(source(429, '', '', '120')(t), (e) => e instanceof UnknownOffer && e.reason === 'rate_limited' && e.retryAfter === 120_000);
});
