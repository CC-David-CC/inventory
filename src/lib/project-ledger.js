import { locationClock, locationProfile } from './location-books.js';
import { lotsTotal } from './lots.js';

export function validateLocationLedger(data) {
  const zones = new Set();
  const locations = new Set();
  for (const location of data.locations) {
    if (!location?.id || locations.has(location.id)) throw Error('Invalid or duplicate inventory location.');
    locations.add(location.id);
    const { timeZone } = locationProfile(location);
    if (timeZone) zones.add(timeZone);
  }
  const rows = new Map();
  for (const entry of [...data.activity, ...Object.values(data.archives ?? {}).flat()]) {
    if (!entry?.id || rows.has(entry.id)) throw Error('Invalid or duplicate history entry.');
    rows.set(entry.id, entry);
    for (const [zone, date] of [[entry.timeZone, entry.localDate], [entry.toTimeZone, entry.toLocalDate]]) {
      if (zone == null && date == null) continue;
      if (!zones.has(zone)) {
        if (!locationProfile({ timeZone: zone }).timeZone) throw Error('Invalid stock activity time zone.');
        zones.add(zone);
      }
      if (locationClock(entry.at, zone).date !== date) throw Error('Invalid local stock activity date.');
    }
    if (entry.transfer || entry.correctsTransferId) {
      if (entry.kind !== 'move' || !Number.isFinite(entry.moved) || entry.moved <= 0 || entry.locationId === entry.toLocationId) {
        throw Error('Invalid inventory transfer.');
      }
      if (entry.movedLots !== undefined && (!Array.isArray(entry.movedLots)
        || entry.movedLots.some((lot) => typeof lot?.date !== 'string' || !Number.isFinite(lot.qty) || lot.qty <= 0)
        || lotsTotal(entry.movedLots) !== entry.moved)) throw Error('Invalid transfer lots.');
    }
  }
  const used = new Map();
  for (const entry of rows.values()) {
    if (!entry.correctsTransferId) continue;
    const original = rows.get(entry.correctsTransferId);
    if (!original?.transfer || original.unit !== entry.unit || original.productId !== entry.productId
      || original.toLocationId !== entry.locationId || original.locationId !== entry.toLocationId
      || Boolean(original.movedLots) !== Boolean(entry.movedLots)) throw Error('Invalid transfer correction link.');
    let left = used.get(original.id);
    if (!left) {
      left = new Map(original.movedLots?.map(({ date, qty }) => [date, qty]) ?? [['', original.moved]]);
      used.set(original.id, left);
    }
    for (const { date, qty } of entry.movedLots ?? [{ date: '', qty: entry.moved }]) {
      const remaining = (left.get(date) ?? 0) - qty;
      if (remaining < -1e-9) throw Error('A correction exceeds the transferred stock.');
      left.set(date, remaining);
    }
  }
}
