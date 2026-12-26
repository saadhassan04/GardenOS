/**
 * Care activity widget (UI layer, L5) — T-072, FR-8.1.
 * Waterings per day (14 days) beside a calendar of all care (12 weeks).
 */

import { el } from '../utils/dom.js';
import { barChart, calendarHeatmap } from '../components/charts.js';
import { dailyEventCounts, dailyActivity } from '../services/analyticsService.js';
import { getSetting } from '../storage/settings.js';
import { registerWidget } from './registry.js';

const FIRST_DAY = { sunday: 0, monday: 1, saturday: 6 };

registerWidget({
  id: 'careCharts',
  title: 'Care activity',
  defaultOrder: 1,
  size: 'large',
  refreshOn: ['events:logged', 'backup:restored'],
  async render(container) {
    // Whole weeks, so each row of the calendar is one weekday.
    const intoWeek = (new Date().getDay() - FIRST_DAY[getSetting('weekStart')] + 7) % 7;
    const [watering, activity] = await Promise.all([
      dailyEventCounts({ type: 'watering', days: 14 }),
      dailyActivity({ days: 11 * 7 + intoWeek + 1 }),
    ]);
    const sum = (series) => series.reduce((total, day) => total + day.count, 0);
    const activeDays = activity.filter((day) => day.count > 0).length;

    container.append(
      el(
        'div',
        { className: 'charts-row' },
        el(
          'div',
          {},
          el('h3', { className: 'widget__heading' }, 'Waterings, last 14 days'),
          barChart(watering, {
            noun: 'watering',
            resting: `${sum(watering)} in total`,
            ariaLabel: `Waterings per day over the last 14 days, ${sum(watering)} in total`,
          }),
        ),
        el(
          'div',
          {},
          el('h3', { className: 'widget__heading' }, 'All care, last 12 weeks'),
          calendarHeatmap(activity, {
            noun: 'log',
            resting: `Active on ${activeDays} ${activeDays === 1 ? 'day' : 'days'}`,
            ariaLabel: `Calendar of care over the last 12 weeks, active on ${activeDays} days`,
          }),
        ),
      ),
      el('p', { className: 'widget__more' }, el('a', { className: 'text-small', href: '#/records' }, 'See every entry in Records →')),
    );
  },
});
