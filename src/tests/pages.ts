// Made-up store pages with structured product data.
export const URL_ = 'https://shop.example.com/p/tee';

export const variant = (id: string, color: string, size: string, price: string, stock = 'InStock', offer: object = {}) => ({
  '@type': 'Product', sku: id, name: `Plain Tee - ${color} / ${size}`, color, size,
  offers: { '@type': 'Offer', price, priceCurrency: 'USD', availability: 'https://schema.org/' + stock, url: `${URL_}?variant=${id}`, ...offer },
});

export const group = (list: unknown[]) => ({
  '@context': 'https://schema.org', '@type': 'ProductGroup', productGroupID: 'g1', name: 'Plain Tee',
  variesBy: ['https://schema.org/color', 'https://schema.org/size'], hasVariant: list,
});

export const page = (...data: unknown[]) => data.map((d) => `<script type="application/ld+json">${JSON.stringify(d)}</script>`).join('');

export const variants = [variant('11', 'Black', 'M', '75.00'), variant('12', 'Black', 'L', '80.00', 'OutOfStock'), variant('13', 'White', 'M', '60.00')];
