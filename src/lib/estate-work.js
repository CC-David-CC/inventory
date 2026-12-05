export const estateTargets = { plot: 'Plot', enclosure: 'Enclosure', asset: 'Asset' };
export const estateMovements = { feed: 'Feed used', supplies: 'Supplies used', harvest: 'Harvest received', loss: 'Stock lost' };
export const estateMovementReason = { feed: 'internal', supplies: 'internal', loss: 'lost' };

const savedRevision = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.[1-9][0-9]{0,17}$/;
const nativeId = /^[A-Za-z0-9_-]{1,128}$/;
const civilDay = /^([1-9][0-9]{3})-[0-9]{2}-[0-9]{2}$/;

function trimmed(value, maximum) {
  return typeof value === 'string' && value.length <= maximum && value.trim() === value && !!value;
}

export function validEstateWork(work) {
  if (!work || !Object.hasOwn(estateTargets, work.targetKind)
    || !trimmed(work.parcel, 160) || !trimmed(work.target, 160)
    || typeof work.propertyRevision !== 'string' || !savedRevision.test(work.propertyRevision)
    || typeof work.visitRevision !== 'string' || !savedRevision.test(work.visitRevision)
    || (work.targetKind === 'asset'
      ? typeof work.assetRevision !== 'string' || !savedRevision.test(work.assetRevision)
      : Object.hasOwn(work, 'assetRevision'))
    || !Number.isSafeInteger(work.minutes) || work.minutes < 0
    || typeof work.day !== 'string' || !civilDay.test(work.day)) return false;
  const date = new Date(work.day+'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(work.day);
}

export function prepareEstateWork(input) {
  const clean = value => typeof value === 'string' ? value.trim() : '';
  const work = {
    parcel: clean(input.parcel), targetKind: input.targetKind, target: clean(input.target), day: input.day,
    minutes: input.minutes, propertyRevision: clean(input.propertyRevision), visitRevision: clean(input.visitRevision),
    ...(input.targetKind === 'asset' && { assetRevision: clean(input.assetRevision) }),
  };
  if (!validEstateWork(work)) {
    throw Error('Enter the parcel and target references, a valid work date, whole labor minutes, and accepted project revisions.');
  }
  return work;
}

export function validEstateHistory(history) {
  const jobs = new Map();
  const visits = new Set();
  for (const entry of history) {
    if (entry?.kind !== 'estate-work') continue;
    if (!validEstateWork(entry.work) || !trimmed(entry.name, 120)
      || !nativeId.test(entry.id ?? '') || !nativeId.test(entry.locationId ?? '')
      || jobs.has(entry.id) || visits.has(entry.work.visitRevision)) return false;
    jobs.set(entry.id, entry);
    visits.add(entry.work.visitRevision);
  }
  return history.every(row => {
    if (!row || !Object.hasOwn(row, 'estateWorkId') && !Object.hasOwn(row, 'estateMovement')) return true;
    const job = jobs.get(row.estateWorkId);
    if (!job || row.locationId !== job.locationId || !Object.hasOwn(estateMovements, row.estateMovement)
      || !nativeId.test(row.productId ?? '') || !Number.isFinite(row.delta) || !row.delta) return false;
    return row.estateMovement === 'harvest' ? row.kind === 'add' && row.delta > 0
      : row.kind === 'remove' && row.delta < 0 && row.reason === estateMovementReason[row.estateMovement];
  });
}
