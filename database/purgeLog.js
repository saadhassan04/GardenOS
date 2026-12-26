/**
 * Purge log (Data layer, L2). Records removed for good leave no tombstone, so
 * another device's copy would bring them back in a merge. Their ids are kept
 * in one appMeta row, written in the same transaction as the removal.
 */

import { STORES } from './stores.js';

const KEY = 'purgedIds';

/**
 * @param {IDBTransaction} tx a readwrite transaction that includes appMeta
 * @param {string[]} ids
 */
export function recordPurge(tx, ids) {
  if (ids.length === 0) {
    return;
  }
  const store = tx.objectStore(STORES.appMeta);
  const request = store.get(KEY);
  request.onsuccess = () => {
    store.put({ key: KEY, value: [...new Set([...(request.result?.value ?? []), ...ids])] });
  };
}

/**
 * The purge list out of appMeta rows (this device's, or an archive's).
 * @param {object[]} rows
 * @returns {string[]}
 */
export function purgedIds(rows = []) {
  return rows.find((row) => row.key === KEY)?.value ?? [];
}
