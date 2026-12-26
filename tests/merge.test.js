/**
 * Merge tests — combining two devices' gardens must never lose a record,
 * resurrect something removed, or double the starter garden.
 */

import { test, assert, assertEqual } from './testKit.js';
import { ALL_STORE_NAMES, STORES } from '../database/stores.js';
import { Repository } from '../database/Repository.js';
import { plantRepository } from '../database/PlantRepository.js';
import { imageRepository } from '../database/ImageRepository.js';
import { exportFull } from '../services/exportService.js';
import { inspectArchive, importCollections } from '../services/importService.js';
import { planMerge, previewMerge, mergeArchive } from '../services/mergeService.js';
import { createPlant, updatePlant, deletePlantPermanently } from '../services/plantService.js';
import { logEvent, logBulk, undoBatch, getTimeline } from '../services/careEventService.js';
import { pause } from './testKit.js';

async function wipe() {
  for (const name of ALL_STORE_NAMES) {
    await new Repository(name).clearAll();
  }
}
const snapshot = async () => (await inspectArchive((await exportFull()).json)).archive;
/** Swap the live database to another "device"'s state. */
const become = async (archive) => {
  await wipe();
  await importCollections(archive, { mode: 'replace' });
};

test('should combine records logged on both devices, and refresh last-watered', async () => {
  await wipe();
  const rose = await createPlant({ name: 'Rose' });
  const base = await snapshot();
  await logEvent(rose.id, 'watering', { occurredAt: '2026-07-05T06:00:00.000Z' });
  const phone = await snapshot();

  await become(base);
  await logEvent(rose.id, 'pruning', { occurredAt: '2026-07-06T06:00:00.000Z' });
  const summary = await mergeArchive(phone, true);

  assertEqual(summary.added.events, 1);
  assertEqual((await getTimeline(rose.id)).items.map((e) => e.type).join(), 'pruning,watering');
  const merged = await plantRepository.get(rose.id);
  assertEqual(merged.derived.lastWateredAt, '2026-07-05T06:00:00.000Z');
  assertEqual(merged.derived.eventCount, 2);

  const again = await mergeArchive(phone, true);
  assertEqual(again.added.events ?? 0, 0, 'merging the same file twice adds nothing');
});

test('should keep the newer edit, and not let a watering count as an edit', async () => {
  await wipe();
  const rose = await createPlant({ name: 'Rose' });
  const base = await snapshot();
  await pause(5);
  await updatePlant(rose.id, { name: 'Desktop name' });
  const desktop = await snapshot();

  await become(base);
  await pause(5);
  await logEvent(rose.id, 'watering'); // later than the desktop rename
  await mergeArchive(desktop, true);
  assertEqual((await plantRepository.get(rose.id)).name, 'Desktop name');

  await mergeArchive(base, true);
  assertEqual((await plantRepository.get(rose.id)).name, 'Desktop name', 'an older file never overwrites');
});

test('should not bring back undone logs or permanently deleted plants', async () => {
  await wipe();
  const rose = await createPlant({ name: 'Rose' });
  const mint = await createPlant({ name: 'Old mint' });
  const { batchId } = await logBulk([rose.id, mint.id], 'watering');
  const other = await snapshot(); // the other device still has all of it

  await undoBatch(batchId);
  await deletePlantPermanently(mint.id);
  const cleaned = await snapshot();
  await mergeArchive(other, true);
  assertEqual((await getTimeline(rose.id)).items.length, 0, 'undone event stays undone');
  assertEqual(await plantRepository.get(mint.id), null, 'deleted plant stays deleted');

  await become(other); // and the removal reaches the other device
  await mergeArchive(cleaned, true);
  assertEqual((await getTimeline(rose.id)).items.length, 0);
  assertEqual(await plantRepository.get(mint.id), null);
});

test('should carry photos across, and keep the harvest of a plant deleted elsewhere', async () => {
  await wipe();
  const okra = await createPlant({ name: 'My okra' });
  const cleanBase = await snapshot();
  await imageRepository.ingest(
    { plantId: okra.id, blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' }), mimeType: 'image/webp', byteSize: 3, width: 1, height: 1, capturedAt: '2026-07-06T09:00:00.000Z' },
    new Blob([new Uint8Array([9])], { type: 'image/webp' }),
    { width: 1, height: 1 },
  );
  await new Repository(STORES.harvests).add({ crop: 'Okra', plantId: okra.id, quantity: 2, unit: 'kg', harvestedAt: T0 });
  const phone = await snapshot();

  await become(cleanBase);
  assertEqual((await mergeArchive(phone, true)).added.images, 1);
  const [image] = (await imageRepository.query({ limit: 5 })).items;
  assertEqual(image.blob.size, 3, 'the photo itself arrives');
  assertEqual(await new Repository(STORES.thumbnails).count(), 1);
  assertEqual((await plantRepository.get(okra.id)).derived.imageCount, 1);

  await become(cleanBase);
  await deletePlantPermanently(okra.id);
  await mergeArchive(phone, true);
  assertEqual(await plantRepository.get(okra.id), null);
  assertEqual(await new Repository(STORES.harvests).count(), 1);
});

test('should show what a merge would do without changing anything', async () => {
  await wipe();
  await createPlant({ name: 'Rose' });
  const file = await snapshot();
  await wipe();
  const preview = await previewMerge(file);
  assertEqual(preview.added.plants, 1);
  assertEqual(await plantRepository.count(), 0);
});

const T0 = '2026-07-01T00:00:00.000Z';
const T1 = '2026-08-01T00:00:00.000Z';
const T2 = '2026-12-01T00:00:00.000Z';
const rec = (id, name, at = T0, extra = {}) => ({ id, name, createdAt: at, updatedAt: at, deletedAt: null, ...extra });
const names = (plan, local) => {
  const plants = new Map(local.plants.map((p) => [p.id, p]));
  plan.deletes.filter((d) => d.store === STORES.plants).forEach((d) => plants.delete(d.id));
  plan.puts.filter((p) => p.store === STORES.plants).forEach((p) => plants.set(p.record.id, p.record));
  return [...plants.values()].map((p) => p.name).sort().join();
};

test('should replace an untouched starter garden instead of doubling it', () => {
  const fresh = { plants: [rec('d1', 'Rose', T2), rec('d2', 'Okra', T2)] };
  const phone = {
    plants: [rec('p1', 'My damask rose', T0, { updatedAt: T1 }), rec('p2', 'Tulsi', T0)],
    events: [{ id: 'e', plantId: 'p2', updatedAt: T1 }],
  };
  assertEqual(names(planMerge(fresh, phone), fresh), 'My damask rose,Tulsi');
  assertEqual(names(planMerge(phone, fresh), phone), 'My damask rose,Tulsi', 'same result the other way round');
});

test('should drop only unused starter copies when both gardens are in use', () => {
  const desktop = {
    plants: [rec('d1', 'Rose', T2), rec('d2', 'Tulsi', T2)],
    events: [{ id: 'e2', plantId: 'd2', updatedAt: T2 }],
  };
  const phone = {
    plants: [rec('p1', 'Rose'), rec('p2', 'Tulsi')],
    events: [{ id: 'e1', plantId: 'p1', updatedAt: T1 }, { id: 'e3', plantId: 'p2', updatedAt: T1 }],
  };
  const plan = planMerge(desktop, phone);
  assertEqual(names(plan, desktop), 'Rose,Tulsi,Tulsi', 'two Tulsis with history are both kept');
  assertEqual(plan.sameName.join(), 'Tulsi', 'and reported');
});

test('should fold the two copies of a built-in care profile into one, keeping the edited one', () => {
  const local = { careProfiles: [rec('b', 'Rose (Karachi)', T2, { source: 'seed', every: 3 })], plants: [rec('x', 'Mine', T2, { careProfileId: 'b' })] };
  const incoming = { careProfiles: [rec('a', 'Rose (Karachi)', T0, { source: 'seed', every: 9, updatedAt: T1 })], plants: [rec('y', 'Theirs', T0, { careProfileId: 'a' })] };
  const plan = planMerge(local, incoming);
  const put = (store) => plan.puts.filter((p) => p.store === store).map((p) => p.record);
  assertEqual(put('careProfiles').map((p) => `${p.id}:${p.every}`).join(), 'a:9');
  assert(plan.deletes.some((d) => d.store === 'careProfiles' && d.id === 'b'), 'the spare copy goes');
  assert(put('plants').every((p) => p.careProfileId === 'a'), 'plants follow the kept copy');
});
