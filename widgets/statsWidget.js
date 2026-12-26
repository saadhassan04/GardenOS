/**
 * Garden at a glance (UI layer, L5) — FR-8.1. Four headline numbers, each
 * with the context that makes it mean something, each a way into the detail.
 */

import { el } from '../utils/dom.js';
import { gardenStats, dailyActivity } from '../services/analyticsService.js';
import { listNeedsWatering, countNeverWatered } from '../services/careProfileService.js';
import { listRecentHarvests } from '../services/kitchenGardenService.js';
import { registerWidget } from './registry.js';

registerWidget({
  id: 'stats',
  title: 'Garden at a glance',
  defaultOrder: 0,
  size: 'full',
  bare: true,
  refreshOn: [
    'plant:created', 'plant:updated', 'plant:deleted', 'plant:archived', 'events:logged',
    'harvest:logged', 'backup:restored',
  ],
  async render(container) {
    const [stats, due, neverWatered, days, harvests] = await Promise.all([
      gardenStats(),
      listNeedsWatering(),
      countNeverWatered(),
      dailyActivity({ days: 14 }),
      listRecentHarvests(200),
    ]);
    const overdue = due.filter((entry) => entry.daysSince > entry.everyDays).length;
    const sum = (series) => series.reduce((total, day) => total + day.count, 0);
    const [before, week] = [sum(days.slice(0, 7)), sum(days.slice(7))];
    const change = week - before;
    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const thisMonth = harvests.filter((harvest) => new Date(harvest.harvestedAt) >= monthStart);

    const tile = (label, value, context, href, warn = false) =>
      el(
        'a',
        { className: 'card stat-tile', href },
        el('span', { className: 'text-small text-muted' }, label),
        el('strong', { className: 'stat-tile__value' }, String(value)),
        el('span', { className: `text-small ${warn ? 'status-row__value--warn' : 'text-muted'}` }, context),
      );

    container.append(
      el(
        'div',
        { className: 'stat-tiles' },
        tile('Need water', due.length, overdue ? `${overdue} overdue` : due.length ? 'All due today' : neverWatered ? 'Nothing due among plants with a history' : 'Everything is on schedule', '#/', overdue > 0),
        tile('Active plants', stats.plantsActive, neverWatered ? `${neverWatered} never watered on record` : 'All have a watering history', '#/plants'),
        tile(
          'Care logged, 7 days',
          week,
          !before && !week ? 'Nothing logged yet' : change === 0 ? 'Same as the week before' : `${Math.abs(change)} ${change > 0 ? 'more' : 'fewer'} than the week before`,
          '#/records',
        ),
        tile('Harvests this month', thisMonth.length, harvests.length ? `Latest: ${harvests[0].crop}, ${harvests[0].quantity} ${harvests[0].unit}` : 'None recorded yet', '#/kitchen'),
      ),
    );
  },
});
