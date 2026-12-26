/**
 * Merge service (Business layer, L3). Combines another device's backup with
 * this device's garden instead of replacing it: logs from both sides are kept,
 * the newer version of an edited record wins, and removals carry across.
 * `planMerge` is pure; `previewMerge` reports it, `mergeArchive` applies it in
 * one transaction.
 */

import { DB_SCHEMA_VERSION } from '../config/constants.js';
import { openDatabase } from '../database/db.js';
import { transactionDone } from '../database/idb.js';
import { STORES } from '../database/stores.js';
import { Repository } from '../database/Repository.js';
import { recordPurge, purgedIds } from '../database/purgeLog.js';
import { KARACHI_STARTER_GARDEN } from '../database/seed/ownerGarden.karachi.js';
import { fromPortableRecord } from './archiveCodec.js';
import { rebuildAllDerivedCaches } from './careEventService.js';
import { ValidationError } from '../utils/errors.js';
import { bus } from '../hooks/bus.js';

/** What a gardener records. Seeing none of it means the garden is untouched. */
const ACTIVITY = ['events', 'images', 'notes', 'tasks', 'harvests', 'sowingBatches', 'pestRecords', 'treatments'];
/** Reserved stores (empty) are left out; thumbnails follow their image. */
const MERGED = ['locations', 'careProfiles', 'plants', ...ACTIVITY];
/** Fields that point at a location or care profile. */
const LINKS = [
  ['plants', 'careProfileId', 'careProfiles'],
  ['plants', 'locationId', 'locations'],
  ['tasks', 'locationId', 'locations'],
  ['sowingBatches', 'locationId', 'locations'],
];

const STARTER_NAMES = new Set(KARACHI_STARTER_GARDEN.map((entry) => entry.name));
const edited = (record) => record.updatedAt !== record.createdAt;
const newer = (a, b) => (b.updatedAt ?? '') > (a.updatedAt ?? '');
const byId = (records = []) => new Map(records.map((record) => [record.id, record]));

/**
 * @param {Record<string, object[]>} localStores live records per store
 * @param {Record<string, object[]>} incomingStores the other device's records
 * @param {{localPurged?: string[], incomingPurged?: string[]}} [options]
 * @returns {{puts: {store: string, record: object}[], deletes: {store: string, id: string}[],
 *   added: Record<string, number>, updated: Record<string, number>, sameName: string[]}}
 */
export function planMerge(localStores, incomingStores, { localPurged = [], incomingPurged = [] } = {}) {
  const local = Object.fromEntries(MERGED.map((name) => [name, byId(localStores[name])]));
  const incoming = Object.fromEntries(MERGED.map((name) => [name, byId(incomingStores[name])]));
  const purged = new Set([...localPurged, ...incomingPurged]);
  const deletes = [];
  const changed = new Set(); // local ids rewritten below: they must be saved even if nothing newer arrives

  // Each device created its own copy of the built-in profiles (and maybe the
  // same balcony): keep one, chosen the same way on both devices.
  const renamed = new Map();
  foldTwins('careProfiles', (r) => (r.source === 'seed' ? r.name : null));
  foldTwins('locations', (r) => r.name.trim().toLowerCase());
  for (const side of [local, incoming]) {
    for (const [store, field, target] of LINKS) {
      for (const record of side[store].values()) {
        const to = renamed.get(`${target}:${record[field]}`);
        if (to) {
          side[store].set(record.id, { ...record, [field]: to });
          if (side === local) {
            changed.add(record.id);
          }
        }
      }
    }
  }

  dropStarterCopies();

  // Deleting a plant erases its log, but harvests and photos stay (as they do on one device).
  const isGone = (store, record) => purged.has(record.id) || (store === 'events' && purged.has(record.plantId));
  const puts = [];
  const added = {};
  const updated = {};
  const count = (tally, store) => { tally[store] = (tally[store] ?? 0) + 1; };
  for (const store of MERGED) {
    for (const record of local[store].values()) {
      if (isGone(store, record)) {
        deletes.push({ store, id: record.id });
      } else if (changed.has(record.id) && !(incoming[store].has(record.id) && newer(record, incoming[store].get(record.id)))) {
        puts.push({ store, record });
      }
    }
    for (const record of incoming[store].values()) {
      if (isGone(store, record)) {
        continue;
      }
      const mine = local[store].get(record.id);
      if (!mine) {
        puts.push({ store, record });
        if (!record.deletedAt) {
          count(added, store);
        }
      } else if (newer(mine, record)) {
        puts.push({ store, record });
        count(updated, store);
      }
    }
  }

  const alive = (record) => !record.deletedAt && !purged.has(record.id);
  const incomingNames = new Map([...incoming.plants.values()].filter(alive).map((p) => [p.name, p.id]));
  const sameName = [...local.plants.values()]
    .filter((p) => alive(p) && incomingNames.has(p.name) && !local.plants.has(incomingNames.get(p.name)))
    .map((p) => p.name);
  return { puts, deletes, added, updated, sameName: [...new Set(sameName)] };

  function foldTwins(store, keyOf) {
    const index = new Map();
    for (const record of incoming[store].values()) {
      const key = record.deletedAt ? null : keyOf(record);
      if (key && !local[store].has(record.id)) {
        index.set(key, record);
      }
    }
    for (const mine of [...local[store].values()]) {
      const theirs = mine.deletedAt || incoming[store].has(mine.id) ? null : index.get(keyOf(mine));
      if (!theirs) {
        continue;
      }
      // An edited copy beats an untouched one, whichever was created later.
      const useTheirs = edited(mine) === edited(theirs) ? newer(mine, theirs) : edited(theirs);
      const id = mine.id < theirs.id ? mine.id : theirs.id;
      const kept = { ...(useTheirs ? theirs : mine), id };
      renamed.set(`${store}:${mine.id === id ? theirs.id : mine.id}`, id);
      local[store].delete(mine.id);
      incoming[store].delete(theirs.id);
      local[store].set(id, kept);
      changed.add(id);
      if (mine.id !== id) {
        deletes.push({ store, id: mine.id });
      }
    }
  }

  /** A new browser starts with its own copy of the starter plants; unused copies give way. */
  function dropStarterCopies() {
    const unused = (side) => {
      const used = new Set();
      for (const store of ACTIVITY) {
        for (const record of side[store].values()) {
          [record.plantId, ...(record.plantIds ?? [])].forEach((id) => used.add(id));
        }
      }
      return new Set([...side.plants.values()]
        .filter((p) => STARTER_NAMES.has(p.name) && !p.deletedAt && !edited(p) && !used.has(p.id))
        .map((p) => p.id));
    };
    const spare = { local: unused(local), incoming: unused(incoming) };
    const untouched = (side, ids) => ids.size === side.plants.size && ACTIVITY.every((store) => side[store].size === 0);
    const localUntouched = untouched(local, spare.local) && incoming.plants.size > 0;
    const incomingUntouched = !localUntouched && untouched(incoming, spare.incoming) && local.plants.size > 0;
    const namesOf = (side) => new Set([...side.plants.values()].map((p) => p.name));

    const incomingNamesBefore = namesOf(incoming);
    for (const id of spare.local) {
      if (!incoming.plants.has(id) && (localUntouched || incomingNamesBefore.has(local.plants.get(id).name))) {
        local.plants.delete(id);
        deletes.push({ store: 'plants', id });
      }
    }
    const localNames = namesOf(local);
    for (const id of spare.incoming) {
      if (!local.plants.has(id) && (incomingUntouched || localNames.has(incoming.plants.get(id).name))) {
        incoming.plants.delete(id);
      }
    }
  }
}

async function loadPlan(archive) {
  if (archive.meta.schemaVersion !== DB_SCHEMA_VERSION) {
    throw new ValidationError('That file comes from a different GardenOS version. Update the app on both devices, then try again.');
  }
  const local = {};
  for (const name of [...MERGED, STORES.appMeta]) {
    local[name] = [];
    await new Repository(name).exportAll((batch) => { local[name].push(...batch); });
  }
  const incoming = Object.fromEntries(
    Object.entries(archive.collections).map(([name, entry]) => [name, entry.records]),
  );
  const incomingPurged = purgedIds(incoming.appMeta);
  return {
    plan: planMerge(local, incoming, { localPurged: purgedIds(local.appMeta), incomingPurged }),
    incomingPurged,
  };
}

/** What merging would do, without changing anything. */
export async function previewMerge(archive) {
  const { added, updated, sameName } = (await loadPlan(archive)).plan;
  return { added, updated, sameName };
}

/**
 * @param {object} archive from inspectArchive()
 * @param {boolean} checksumOk from inspectArchive()
 * @returns {Promise<{added: Record<string, number>, updated: Record<string, number>, sameName: string[]}>}
 */
export async function mergeArchive(archive, checksumOk) {
  if (!checksumOk) {
    throw new ValidationError('That file failed its integrity check, so nothing was changed');
  }
  const { plan, incomingPurged } = await loadPlan(archive);
  const thumbs = byThumbId(archive.collections[STORES.thumbnails]?.records);

  const db = await openDatabase();
  const tx = db.transaction([...MERGED, STORES.thumbnails, STORES.appMeta], 'readwrite');
  for (const { store, id } of plan.deletes) {
    tx.objectStore(store).delete(id);
    if (store === STORES.images) {
      tx.objectStore(STORES.thumbnails).delete(id);
    }
  }
  for (const { store, record } of plan.puts) {
    tx.objectStore(store).put(fromPortableRecord(record));
    if (store === STORES.images && thumbs.has(record.id)) {
      tx.objectStore(STORES.thumbnails).put(fromPortableRecord(thumbs.get(record.id)));
    }
  }
  recordPurge(tx, incomingPurged);
  tx.objectStore(STORES.appMeta).put({ key: 'lastMergeAt', value: new Date().toISOString() });
  await transactionDone(tx);

  await rebuildAllDerivedCaches(); // last watered, counts: recomputed from the combined log
  bus.emit('backup:restored', { merged: true });
  return { added: plan.added, updated: plan.updated, sameName: plan.sameName };
}

function byThumbId(records = []) {
  return new Map(records.map((record) => [record.imageId, record]));
}
