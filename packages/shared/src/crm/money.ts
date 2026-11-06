/**
 * Exact money for CRM deals. Amounts are integer minor units of their currency (cents for
 * USD, yen for JPY, fils for BHD). Decimal input is parsed with string arithmetic — never
 * floating point — and amounts in different currencies are never added together.
 */

/** Largest amount accepted (minor units) so that amount × 100 stays an exact integer. */
export const MAX_AMOUNT_MINOR = 90_000_000_000_000;

const exponentCache = new Map<string, number>();

/** Minor-unit exponent of an ISO 4217 currency (2 for USD, 0 for JPY, 3 for BHD). Throws for unknown codes. */
export function currencyExponent(currency: string): number {
  const code = currency.toUpperCase();
  const cached = exponentCache.get(code);
  if (cached !== undefined) return cached;
  if (!/^[A-Z]{3}$/.test(code)) throw new RangeError(`Invalid currency code: ${currency}`);
  const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('currency');
  if (supported && !supported.includes(code)) throw new RangeError(`Unknown currency code: ${currency}`);
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2;
  exponentCache.set(code, digits);
  return digits;
}

export function isValidCurrency(currency: string): boolean {
  try {
    currencyExponent(currency);
    return true;
  } catch {
    return false;
  }
}

export class AmountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AmountError';
  }
}

/**
 * Parses a non-negative decimal string ("1500", "1500.5", "1500.50") into minor units.
 * More fraction digits than the currency allows is an error, not a rounding.
 */
export function parseAmountToMinor(input: string | number, currency: string): number {
  const exponent = currencyExponent(currency);
  const text = typeof input === 'number' ? String(input) : input.trim().replace(/,/g, '');
  const match = /^(\d{1,16})(?:\.(\d+))?$/.exec(text);
  if (!match) throw new AmountError('Amount must be a non-negative number like 1500 or 1500.50');
  const [, whole, fraction = ''] = match;
  if (fraction.length > exponent) throw new AmountError(`${currency.toUpperCase()} allows at most ${exponent} decimal place${exponent === 1 ? '' : 's'}`);
  const minor = Number(whole + fraction.padEnd(exponent, '0'));
  if (!Number.isSafeInteger(minor) || minor > MAX_AMOUNT_MINOR) throw new AmountError('Amount is too large');
  return minor;
}

/** Minor units → plain decimal string ("1500.50"), exact. */
export function formatMinor(minor: number, currency: string): string {
  const exponent = currencyExponent(currency);
  const negative = minor < 0;
  const digits = String(Math.abs(minor)).padStart(exponent + 1, '0');
  const value = exponent === 0 ? digits : `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
  return negative ? `-${value}` : value;
}

/** amount × probability%, rounded half up to a whole minor unit (exact integer math). */
export function weightedMinor(amountMinor: number, probability: number): number {
  if (!Number.isInteger(probability) || probability < 0 || probability > 100) throw new RangeError('Probability must be an integer 0–100');
  return Math.floor((amountMinor * probability + 50) / 100);
}

/** Sums amounts per currency. Never returns a cross-currency total. */
export function sumByCurrency(items: Iterable<{ currency: string; amountMinor: number }>): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const { currency, amountMinor } of items) {
    const next = (totals[currency] ?? 0) + amountMinor;
    if (!Number.isSafeInteger(next)) throw new RangeError('Total exceeds the exact integer range');
    totals[currency] = next;
  }
  return totals;
}
