// Amounts are stored as whole minor units. The digits follow ISO 4217, which is
// not always what a browser shows by default, so both sides read them here.
const exponents: Record<string, number> = {
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0, UGX: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
};

export const minorDigits = (currency: string): number => exponents[currency] ?? 2;

/** What a person typed, as minor units. Null rather than rounded when it is not an exact positive amount. */
export function parseMinor(value: string, currency: string): number | null {
  const match = value.trim().match(/^(\d{1,9})(?:\.(\d{0,6}))?$/);
  if (!match) return null;
  const digits = minorDigits(currency);
  const fraction = (match[2] || '').replace(/0+$/, '');
  if (fraction.length > digits) return null;
  const minor = Number(match[1] + fraction.padEnd(digits, '0'));
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

/** The plain number, fit for a text box. */
export const decimalOf = (minor: number, currency: string): string => (minor / 10 ** minorDigits(currency)).toFixed(minorDigits(currency));

export function formatMinor(minor: number, currency: string): string {
  const digits = minorDigits(currency);
  const format = new Intl.NumberFormat(undefined, { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits });
  return format.format(minor / 10 ** digits);
}
