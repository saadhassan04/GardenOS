/**
 * Chart primitives (UI layer, L5) — UI_GUIDELINES.md §7 Charts, T-072.
 * No chart libraries (ADR-0001): a bar chart and a calendar heatmap built
 * from plain elements, so theme colours apply by themselves and every mark
 * can show its value on hover, tap or keyboard focus. Sizes go through the
 * CSSOM because the CSP blocks inline style attributes.
 */

import { el } from '../utils/dom.js';

const asDate = (key) => new Date(`${key}T12:00:00`);
const format = (key, options) => asDate(key).toLocaleDateString('en-GB', options);
const describe = (day, noun) =>
  `${format(day.date, { weekday: 'short', day: 'numeric', month: 'short' })}: ${day.count} ${noun}${day.count === 1 ? '' : 's'}`;

/** One shared line under a chart that names the mark being pointed at. */
function readout(resting) {
  const line = el('p', { className: 'chart__readout text-small text-muted' }, resting);
  const show = (event) => {
    line.textContent = event.target.closest('[data-tip]')?.dataset.tip ?? resting;
  };
  const watch = (plot) => {
    for (const type of ['pointerover', 'click']) {
      plot.addEventListener(type, show);
    }
    plot.addEventListener('pointerleave', () => { line.textContent = resting; });
  };
  return { line, watch };
}

/**
 * Vertical bar chart for a short daily series. The highest day and today are labelled.
 * @param {{date: string, count: number}[]} series oldest → newest
 * @param {{ariaLabel: string, noun: string, resting: string}} options
 * @returns {HTMLElement}
 */
export function barChart(series, { ariaLabel, noun, resting }) {
  const max = Math.max(1, ...series.map((day) => day.count));
  const peak = series.findIndex((day) => day.count === max);
  const { line, watch } = readout(resting);
  const plot = el(
    'div',
    { className: 'bars', role: 'img', 'aria-label': ariaLabel },
    ...series.map((day, i) => {
      const fill = el('span', { className: 'bars__fill' });
      fill.style.height = `${(day.count / max) * 100}%`;
      const last = i === series.length - 1;
      const labelled = day.count > 0 && (i === peak || last);
      return el(
        'div',
        { className: 'bars__day', dataset: { tip: describe(day, noun) } },
        el('span', { className: 'bars__plot' }, labelled ? el('span', { className: 'bars__value' }, String(day.count)) : null, fill),
        // Every other day is named, counting back from today, so labels never crowd.
        el('span', { className: 'bars__label' }, last ? 'Today' : (series.length - 1 - i) % 2 ? '' : format(day.date, { day: 'numeric' })),
      );
    }),
  );
  watch(plot);
  return el('div', { className: 'chart' }, plot, line, textAlternative(series));
}

/**
 * Calendar heatmap: one column per week, one row per weekday.
 * @param {{date: string, count: number}[]} series oldest → newest, starting on the first day of a week
 * @param {{ariaLabel: string, noun: string, resting: string}} options
 * @returns {HTMLElement}
 */
export function calendarHeatmap(series, { ariaLabel, noun, resting }) {
  const max = Math.max(1, ...series.map((day) => day.count));
  const { line, watch } = readout(resting);
  const grid = el('div', { className: 'heat', role: 'img', 'aria-label': ariaLabel });
  const place = (node, column, row) => {
    node.style.gridColumn = String(column);
    node.style.gridRow = String(row);
    grid.append(node);
  };
  for (const row of [0, 2, 4]) {
    place(el('span', { className: 'heat__label' }, format(series[row].date, { weekday: 'short' })), 1, row + 2);
  }
  let month = '';
  let lastLabel = -9;
  series.forEach((day, i) => {
    const week = Math.floor(i / 7);
    const name = format(day.date, { month: 'short' });
    if (i % 7 === 0 && name !== month) {
      month = name;
      if (week - lastLabel >= 3) { // a month that starts right after the first column would overlap
        place(el('span', { className: 'heat__label heat__label--month' }, name), week + 2, 1);
        lastLabel = week;
      }
    }
    const level = day.count === 0 ? 0 : Math.ceil((day.count / max) * 4);
    place(el('span', { className: `heat__cell heat__cell--${level}`, dataset: { tip: describe(day, noun) } }), week + 2, (i % 7) + 2);
  });
  watch(grid);
  const legend = el(
    'span',
    { className: 'heat__legend text-small text-muted', 'aria-hidden': 'true' },
    'Less',
    ...[0, 1, 2, 3, 4].map((level) => el('span', { className: `heat__cell heat__cell--${level}` })),
    'More',
  );
  return el('div', { className: 'chart' }, grid, el('div', { className: 'heat__foot' }, line, legend), textAlternative(series));
}

/** Data alternative for assistive tech (UI_GUIDELINES.md §10). */
function textAlternative(series) {
  const active = series.filter((day) => day.count > 0);
  const summary = active.length === 0
    ? 'No activity in this period.'
    : active.map((day) => `${day.date}: ${day.count}`).join(', ');
  return el('span', { className: 'visually-hidden' }, summary);
}
