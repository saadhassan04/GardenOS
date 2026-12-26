/**
 * Records service (Business layer, L3). The garden-wide record book behind the
 * Records page: a searchable journal of every logged event, catch-up logging
 * for past days, and spreadsheet export. Reads existing stores; adds none.
 */

import { eventRepository } from '../database/EventRepository.js';
import { plantRepository } from '../database/PlantRepository.js';
import { EVENT_TYPES } from '../config/registries.js';
import { localDateString, dateToOccurredAt } from '../utils/dates.js';
import { describeFeeding } from './fertilizerService.js';
import { logBulk } from './careEventService.js';

/** Local calendar dates (YYYY-MM-DD, both included) → an occurredAt key range. */
function dayRange(from, to) {
  const start = new Date(from ? `${from}T00:00:00` : 0).toISOString();
  const end = new Date(to ? `${to}T23:59:59.999` : Date.now() + 86_400_000).toISOString();
  return [start, end];
}

/**
 * The journal, newest first.
 * @param {{from?: string, to?: string, plantId?: string, type?: string, search?: string}} [filters]
 *   dates are local YYYY-MM-DD, both ends included
 * @returns {Promise<{id: string, occurredAt: string, plantId: string, plantName: string,
 *   type: string, label: string, details: string}[]>}
 */
export async function listJournal({ from, to, plantId, type, search = '' } = {}) {
  const [{ items }, { items: plants }] = await Promise.all([
    eventRepository.query({
      index: 'occurredAt',
      range: IDBKeyRange.bound(...dayRange(from, to)),
      direction: 'prev',
      limit: Infinity,
    }),
    plantRepository.query({ limit: Infinity, includeDeleted: true }),
  ]);
  const nameOf = new Map(plants.map((plant) => [plant.id, plant.name]));
  const needle = search.trim().toLowerCase();
  return items
    .filter((event) => (!plantId || event.plantId === plantId) && (!type || event.type === type))
    .map((event) => ({
      id: event.id,
      occurredAt: event.occurredAt,
      plantId: event.plantId,
      plantName: nameOf.get(event.plantId) ?? 'Removed plant',
      type: event.type,
      label: EVENT_TYPES[event.type]?.label ?? event.type,
      details: describeEvent(event),
    }))
    .filter((row) => !needle || `${row.plantName} ${row.label} ${row.details}`.toLowerCase().includes(needle));
}

function describeEvent({ type, data = {} }) {
  const main = {
    'fertilizing': () => describeFeeding(data),
    'harvest': () => [data.quantity, data.unit].filter(Boolean).join(' '),
    'pest-observation': () => [data.pestType, data.severity].filter(Boolean).join(' · '),
    'treatment': () => data.product,
    'stage-change': () => (data.to ? `${data.from} → ${data.to}` : ''),
  }[type]?.();
  return [main, data.note].filter(Boolean).join(' — ');
}

/**
 * How often one care type was logged per plant and day.
 * @param {string} type @param {string} from @param {string} to local dates, both included
 * @returns {Promise<Map<string, number>>} key `${plantId}|${YYYY-MM-DD}`
 */
export async function countsByDay(type, from, to) {
  const [start, end] = dayRange(from, to);
  const { items } = await eventRepository.query({
    index: 'type_occurredAt',
    range: IDBKeyRange.bound([type, start], [type, end]),
    limit: Infinity,
  });
  const counts = new Map();
  for (const event of items) {
    const key = `${event.plantId}|${localDateString(new Date(event.occurredAt))}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Log one care type for several plants on several days.
 * @param {string} type
 * @param {{plantId: string, date: string}[]} cells
 * @returns {Promise<string[]>} one batchId per day, for Undo
 */
export async function logCatchUp(type, cells) {
  const byDate = new Map();
  for (const { plantId, date } of cells) {
    byDate.set(date, [...(byDate.get(date) ?? []), plantId]);
  }
  const batchIds = [];
  for (const [date, plantIds] of byDate) {
    batchIds.push((await logBulk(plantIds, type, { occurredAt: dateToOccurredAt(date) })).batchId);
  }
  return batchIds;
}

/**
 * Rows → CSV text that opens correctly in Excel (UTF-8 mark, quoted cells).
 * Text that a spreadsheet would run as a formula is defused with an apostrophe.
 * @param {(string|number|null|undefined)[][]} rows
 * @returns {string}
 */
export function toCsv(rows) {
  const cell = (value) => {
    const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}`;
}
