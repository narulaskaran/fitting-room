// What counts as proof of one variant's price. Every page is made up.
import assert from 'node:assert/strict';
import test from 'node:test';
import { robotsDisallow, structuredSource } from '../server/service/checker.js';
import { findOffer, type Target, toMinor, UnknownOffer } from '../server/service/offers.js';
import { group, page, URL_, variant, variants } from './pages.js';
import { decimalOf, parseMinor } from '../shared/money.js';

const target = (options: Record<string, string>, extra: Partial<Target> = {}): Target => ({ url: URL_, product_id: null, variant_id: null, options, ...extra });
const unknown = (reason: string) => (e: unknown) => e instanceof UnknownOffer && (assert.equal(e.reason, reason), true);
const proves = (html: string, t: Target, reason: string) => assert.throws(() => findOffer(html, URL_, t), unknown(reason), reason);

test('one exact variant gives its own offer, sold out or not', () => {
  const found = findOffer(page(group(variants)), URL_, target({ Color: 'black', Size: 'M' }));
  assert.deepEqual([found.product_id, found.variant_id, found.price_minor, found.currency, found.in_stock], ['g1', '11', 7500, 'USD', true]);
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

test('a link’s variant is read whole and nothing may contradict it', () => {
  const blue = (id: string, offer: object = {}) => variant(id, 'Blue', 'M', '50', 'InStock', offer);
  const at = (query: string, extra: Partial<Target> = {}) => target({}, { url: URL_ + query, ...extra });
  const finds = (html: string, t: Target, reason?: string) =>
    reason ? assert.throws(() => findOffer(html, t.url, t), unknown(reason), reason) : findOffer(html, t.url, t);
  const sibling = page(group([blue('blue-1')]));
  finds(sibling, at('?variant=blue-2'), 'variant_not_found');
  assert.equal((finds(sibling, at('?variant=blue%2D1')) as { variant_id: string }).variant_id, 'blue-1');
  assert.equal(findOffer(page(group([blue('blue-1', { url: '?variant=blue-1' })])), URL_, target({ color: 'Blue', size: 'M' })).variant_id, 'blue-1');
  finds(sibling, at('?variant=blue-1&variant=blue-2'), 'conflicting_target');
  finds(sibling, at('?variant=blue-1', { variant_id: 'blue-2' }), 'conflicting_target');
  finds(page(group([blue('blue-1', { url: URL_ + '?variant=blue-9' })])), at('?variant=blue-1'), 'variant_not_found');
  for (const offer of [{ url: URL_ + '?variant=blue-1&variant=blue-9' }, { sku: 'blue-9' }]) {
    finds(page(group([blue('blue-1', offer)])), at('?variant=blue-1'), 'conflicting_identity');
  }
  proves(page(group(variants)), target({ color: 'Black', size: 'M' }, { product_id: '13' }), 'product_changed');
});

test('requested and stated options must all be proven', () => {
  const plain = { ...variant('11', 'Black', 'M', '75'), color: undefined };
  proves(page(group([plain])), target({ color: 'Black', size: 'M' }, { variant_id: '11' }), 'option_mismatch');
  for (const name of ['Color', 'Colour']) {
    proves(page(group([{ ...variant('11', 'Black', 'M', '75'), additionalProperty: { name, value: 'White' } }])), target({ size: 'M' }, { variant_id: '11' }), 'conflicting_identity');
  }
});

test('channel, market, dates and second prices are never assumed', () => {
  const pick = target({ color: 'Black', size: 'M' });
  const one = (offer: object) => page(group([variant('11', 'Black', 'M', '75', 'InStock', offer)]));
  const now = Date.UTC(2030, 5, 15, 12);
  const refuses = (offer: object, reason: string, t = pick) => assert.throws(() => findOffer(one(offer), t.url, t, now), unknown(reason), JSON.stringify(offer));
  for (const stock of ['OnlineOnly', 'InStoreOnly', 'PreOrder', 'BackOrder']) refuses({ availability: stock }, 'stock_missing');
  refuses({ priceValidUntil: '2030-06-14' }, 'price_expired');
  refuses({ priceSpecification: { price: '75', validThrough: '2030-01-01' } }, 'price_expired');
  refuses({ priceSpecification: { price: '60' } }, 'conflicting_offers');
  refuses({ priceSpecification: { price: '60', validForMemberTier: 'Club' } }, 'conditional_offer');
  const listed = findOffer(one({ priceValidUntil: '2030-06-15', priceSpecification: { priceType: 'https://schema.org/ListPrice', price: '90' } }), URL_, pick, now);
  assert.equal(listed.price_minor, 7500);

  const british = target(pick.options, { url: 'https://shop.example.com/en-gb/p/tee' });
  const home = 'https://shop.example.com/en-gb/p/tee';
  assert.equal(findOffer(one({ url: home + '?variant=11', eligibleRegion: 'GB' }), home, british, now).variant_id, '11');
  refuses({ url: 'https://shop.example.com/en-us/p/tee' }, 'market_mismatch', british);
  refuses({ url: home, eligibleRegion: { name: 'US' } }, 'market_mismatch', british);
  refuses({ url: home, ineligibleRegion: 'GB' }, 'market_mismatch', british);
  refuses({ areaServed: 'US' }, 'market_mismatch');
  refuses({ url: URL_ + '?currency=EUR' }, 'market_mismatch');
  for (const away of ['https://shop.example.com/en-us/p/tee', 'https://shop.example.com/en-gb/p/tee?country=US', 'https://shop.example.com/']) {
    assert.throws(() => findOffer(one({}), away, british, now), unknown('redirected'), away);
  }
});

test('robots rules that cannot be read stop the check and are not remembered', async () => {
  let robots: number | 'down' = 503;
  const asked: string[] = [];
  const source = structuredSource(async (url) => {
    asked.push(new URL(url).pathname);
    if (!url.endsWith('/robots.txt')) return { status: 200, url, type: 'text/html', body: Buffer.from(page(group(variants))) };
    if (robots === 'down') throw new Error('timed out');
    return { status: robots, url, type: 'text/plain', body: Buffer.from(''), retryAfter: '60' };
  });
  const t = target({ color: 'Black', size: 'M' });
  await assert.rejects(source(t), (e) => e instanceof UnknownOffer && e.reason === 'store_error' && e.retryAfter === 60_000);
  robots = 429;
  await assert.rejects(source(t), unknown('rate_limited'));
  robots = 'down';
  await assert.rejects(source(t), /timed out/);
  assert.deepEqual(asked, ['/robots.txt', '/robots.txt', '/robots.txt']);
  robots = 404;
  assert.equal((await source(t)).price_minor, 7500);
  // Many wildcards cost no more than one pass over the address each.
  const started = Date.now();
  assert.equal(robotsDisallow('User-agent: *\nDisallow: /' + '*a'.repeat(5000) + '*b$', '/' + 'a'.repeat(20000)), false);
  assert.deepEqual(['/x.pdf', '/x.pdf?a'].map((p) => robotsDisallow('User-agent: *\nDisallow: /*.pdf$', p)), [true, false]);
  assert.equal(Date.now() - started < 1000, true);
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

test('a typed amount becomes minor units exactly or not at all', () => {
  assert.equal(parseMinor(' 50.50 ', 'USD'), 5050);
  assert.equal(parseMinor('50.', 'USD'), 5000);
  assert.equal(parseMinor('5000', 'JPY'), 5000);
  assert.equal(parseMinor('1.234', 'KWD'), 1234);
  for (const [text, currency] of [['50.005', 'USD'], ['1.5', 'JPY'], ['0', 'USD'], ['-1', 'USD'], ['1,50', 'USD'], ['', 'USD']]) assert.equal(parseMinor(text, currency), null, text);
  assert.equal(decimalOf(5050, 'USD'), '50.50');
  assert.equal(decimalOf(5000, 'JPY'), '5000');
});
