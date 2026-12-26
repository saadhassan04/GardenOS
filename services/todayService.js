/**
 * Today service (Business layer, L3) — PHASE2_HANDOFF §5.1.
 * A read model over existing stores: what needs the gardener today.
 * `buildToday` is pure (one test); `getToday` just loads its inputs.
 */

import { plantRepository } from '../database/PlantRepository.js';
import { listCareProfiles, wateringSchedule, fertilizeSchedule } from './careProfileService.js';
import { listLocations } from './locationsService.js';
import { listActivePests } from './pestService.js';
import { listTreatmentsForPest } from './treatmentService.js';
import { getInbox } from './taskSchedulerService.js';
import { calendarDays } from '../utils/dates.js';

/**
 * @param {{plants: object[], profiles: object[], locations: object[],
 *   tasks: object[], pests: object[]}} input pests carry `lastTreatment`
 * @param {Date} now
 */
export function buildToday({ plants, profiles, locations, tasks, pests }, now) {
  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const locationName = new Map(locations.map((l) => [l.id, l.name]));
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);

  const groupMap = new Map();
  const noHistory = [];
  const feed = new Map(); // plant id → item
  const neverFed = [];
  const tomorrow = { water: 0, feed: 0 };

  for (const plant of plants) {
    const profile = plant.careProfileId ? profileById.get(plant.careProfileId) ?? null : null;

    const water = wateringSchedule(plant, profile, now);
    if (water) {
      const last = plant.derived?.lastWateredAt;
      if (water.neverWatered) {
        noHistory.push(plant); // D2: unknown history is not an alarm
      } else {
        if (water.daysUntil === 1) {
          tomorrow.water += 1;
        }
        const done = Date.parse(last) >= startOfToday.getTime();
        if (done || water.daysUntil <= 0) {
          const key = plant.locationId ?? '';
          if (!groupMap.has(key)) {
            groupMap.set(key, { location: locationName.get(key) ?? 'No location', items: [] });
          }
          groupMap.get(key).items.push({ plant, done, wateredAt: done ? last : null, overdueDays: Math.max(0, -water.daysUntil) });
        }
      }
    }

    // Never fed is not an alarm (D2), but it is listed apart so feeding can get started.
    const fertilize = fertilizeSchedule(plant, profile, now);
    if (fertilize?.neverDone) {
      neverFed.push(plant);
    } else if (fertilize) {
      if (fertilize.daysUntil === 1) {
        tomorrow.feed += 1;
      }
      if (fertilize.daysUntil <= 0) {
        feed.set(plant.id, { plant, overdueDays: -fertilize.daysUntil, lastAt: plant.derived.lastFertilizedAt });
      }
    }
  }

  const groups = [...groupMap.values()];
  for (const group of groups) {
    group.items.sort((a, b) => a.done - b.done || b.overdueDays - a.overdueDays || a.plant.name.localeCompare(b.plant.name));
    group.dueCount = group.items.filter((item) => !item.done).length;
  }
  groups.sort((a, b) => b.dueCount - a.dueCount || a.location.localeCompare(b.location));

  const plantName = new Map(plants.map((p) => [p.id, p.name]));
  const problems = pests
    .map((pest) => ({
      pest,
      names: pest.plantIds.map((id) => plantName.get(id)).filter(Boolean),
      treatedAt: pest.lastTreatment?.appliedAt ?? null,
      outcomePending: !!pest.lastTreatment && !pest.lastTreatment.outcome,
    }))
    .filter((entry) => entry.names.length > 0)
    .sort((a, b) => (a.treatedAt ?? '').localeCompare(b.treatedAt ?? '')); // untreated ('') first, then oldest

  // A watering task repeats what the Water list already says, unless one of its plants isn't on it.
  const inWaterList = new Set(groups.flatMap((g) => g.items.map((item) => item.plant.id)));
  const dueTasks = tasks.filter((task) =>
    task.taskType !== 'watering' || !task.plantIds.length || task.plantIds.some((id) => !inWaterList.has(id)));

  // Feeding is one list per place, whether the care schedule or a task asks for it.
  const plantById = new Map(plants.map((p) => [p.id, p]));
  const otherTasks = [];
  for (const task of dueTasks) {
    const plant = task.taskType === 'fertilizing' && task.plantIds.length === 1 ? plantById.get(task.plantIds[0]) : null;
    if (!plant) {
      otherTasks.push(task);
    } else if (!feed.has(plant.id)) {
      feed.set(plant.id, { plant, overdueDays: calendarDays(task.dueAt, now), lastAt: plant.derived?.lastFertilizedAt ?? null });
    }
  }
  const feedByPlace = new Map();
  for (const item of [...feed.values()].sort((a, b) => b.overdueDays - a.overdueDays || a.plant.name.localeCompare(b.plant.name))) {
    const location = locationName.get(item.plant.locationId) ?? 'No location';
    feedByPlace.set(location, [...(feedByPlace.get(location) ?? []), item]);
  }
  const feedGroups = [...feedByPlace].map(([location, items]) => ({ location, items }))
    .sort((a, b) => b.items.length - a.items.length || a.location.localeCompare(b.location));

  const waterDue = groups.reduce((n, g) => n + g.dueCount, 0);
  const waterTotal = groups.reduce((n, g) => n + g.items.length, 0);
  return {
    water: { groups, noHistory },
    feed: feedGroups,
    neverFed: neverFed.filter((plant) => !feed.has(plant.id)),
    problems,
    tasks: otherTasks,
    tomorrow,
    counts: { water: waterDue, waterTotal, feed: feed.size, problems: problems.length },
  };
}

/** @param {Date} [now] */
export async function getToday(now = new Date()) {
  const [plants, profiles, locations, pests, inbox] = await Promise.all([
    plantRepository.listByStatus('active'),
    listCareProfiles(),
    listLocations(),
    listActivePests(),
    getInbox(now),
  ]);
  for (const pest of pests) {
    pest.lastTreatment = (await listTreatmentsForPest(pest.id))[0] ?? null;
  }
  return buildToday({ plants, profiles, locations, tasks: [...inbox.overdue, ...inbox.dueToday], pests }, now);
}
