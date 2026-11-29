import { CURRENCIES } from './currencies.js';
import { locationTotals } from './inventory.js';
import { round2 } from './util.js';

const codes = new Set(CURRENCIES.map(({ code }) => code));
const clocks = new Map();

export function locationProfile({ timeZone = '', currency = '', rate = null, rateBase = '' }) {
  if (timeZone) {
    if (typeof timeZone !== 'string' || !/^(?:UTC|[a-z_]+(?:\/[a-z0-9_+.-]+)+)$/i.test(timeZone)) {
      throw Error('Enter an IANA time zone such as America/Los_Angeles or Asia/Tokyo.');
    }
    try { new Intl.DateTimeFormat(undefined, { timeZone }); }
    catch { throw Error('That time zone is not recognized.'); }
  }
  if (currency && !codes.has(currency)) throw Error('Unsupported reporting currency.');
  if (currency && rateBase && currency !== rateBase) {
    if (!codes.has(rateBase) || typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0 || rate > 1e9) {
      throw Error('Enter a positive conversion rate from the inventory currency.');
    }
    return { timeZone, currency, rate, rateBase };
  }
  return { timeZone, currency, rate: null, rateBase: '' };
}

export function locationClock(at, timeZone) {
  if (!clocks.has(timeZone)) {
    clocks.set(timeZone, new Intl.DateTimeFormat('en-GB', {
      timeZone: timeZone || undefined, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }));
  }
  const parts = Object.fromEntries(clocks.get(timeZone).formatToParts(new Date(at)).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export function locationValuation(products, location, baseCurrency) {
  const totals = locationTotals(products, location.id);
  const currency = location.currency || baseCurrency;
  const rate = currency === baseCurrency ? 1 : location.rateBase === baseCurrency ? location.rate : null;
  return { ...totals, currency, rate, localValue: rate > 0 ? round2(totals.value * rate) : null };
}
