/** Record-book tests: journal, corrections, catch-up logging, spreadsheet export. */

import { test, assert, assertEqual } from './testKit.js';
import { ALL_STORE_NAMES } from '../database/stores.js';
import { Repository } from '../database/Repository.js';
import { createPlant, getPlant } from '../services/plantService.js';
import { logEvent, deleteEvent, restoreEvent } from '../services/careEventService.js';
import { listJournal, countsByDay, logCatchUp, toCsv } from '../services/recordsService.js';
import { localDateString, relativeDate } from '../utils/dates.js';

const at = (daysAgo, hour = 12) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, 0, 0, 0);
  return d;
};
async function wipe() {
  for (const name of ALL_STORE_NAMES) {
    await new Repository(name).clearAll();
  }
}

test('should filter the journal by plant, type, dates and text', async () => {
  await wipe();
  const rose = await createPlant({ name: 'Rose' });
  const okra = await createPlant({ name: 'Okra' });
  await logEvent(rose.id, 'watering', { occurredAt: at(1).toISOString() });
  await logEvent(rose.id, 'fertilizing', { occurredAt: at(2).toISOString(), data: { product: 'Seaweed', dose: '5 ml/L' } });
  await logEvent(okra.id, 'observation', { occurredAt: at(40).toISOString(), data: { note: 'First flower' } });

  assertEqual((await listJournal()).map((r) => r.plantName).join(), 'Rose,Rose,Okra', 'newest first');
  assertEqual((await listJournal({ plantId: okra.id })).length, 1);
  assertEqual((await listJournal({ type: 'fertilizing' }))[0].details, 'Seaweed · 5 ml/L');
  assertEqual((await listJournal({ from: localDateString(at(30)) })).length, 2);
  assertEqual((await listJournal({ from: localDateString(at(2)), to: localDateString(at(2)) })).length, 1, 'both ends included');
  assertEqual((await listJournal({ search: 'flower' })).map((r) => r.plantName).join(), 'Okra');
});

test('should remove a wrong entry, correct last-watered, and put it back', async () => {
  await wipe();
  const rose = await createPlant({ name: 'Rose' });
  await logEvent(rose.id, 'watering', { occurredAt: at(5).toISOString() });
  const { event } = await logEvent(rose.id, 'watering', { occurredAt: at(1).toISOString() });

  await deleteEvent(event.id);
  let derived = (await getPlant(rose.id)).derived;
  assertEqual(derived.lastWateredAt, at(5).toISOString());
  assertEqual(derived.eventCount, 1);

  await restoreEvent(event.id);
  derived = (await getPlant(rose.id)).derived;
  assertEqual(derived.lastWateredAt, at(1).toISOString());
  assertEqual(derived.eventCount, 2);
});

test('should log several past days at once', async () => {
  await wipe();
  const rose = await createPlant({ name: 'Rose' });
  const okra = await createPlant({ name: 'Okra' });
  const d1 = localDateString(at(1));
  const d3 = localDateString(at(3));
  const batchIds = await logCatchUp('watering', [
    { plantId: rose.id, date: d1 }, { plantId: okra.id, date: d1 }, { plantId: rose.id, date: d3 },
  ]);
  assertEqual(batchIds.length, 2, 'one undoable batch per day');
  const counts = await countsByDay('watering', d3, d1);
  assertEqual(counts.get(`${rose.id}|${d1}`), 1);
  assertEqual(counts.get(`${rose.id}|${d3}`), 1);
  assertEqual(counts.get(`${okra.id}|${d3}`), undefined);
  assertEqual(localDateString(new Date((await getPlant(rose.id)).derived.lastWateredAt)), d1);
});

test('should write CSV that Excel opens safely', () => {
  const csv = toCsv([['Name', 'Note'], ['Rose, red', 'said "hi"'], ['=1+1', null], ['-', 3]]);
  assertEqual(csv, '\uFEFFName,Note\r\n"Rose, red","said ""hi"""\r\n\'=1+1,\r\n\'-,3');
});

test('should say "yesterday" for last evening, whatever the hour', () => {
  assertEqual(relativeDate(at(0, 0).toISOString()), 'today');
  assertEqual(relativeDate(at(1, 23).toISOString()), 'yesterday');
});
