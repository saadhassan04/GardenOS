/**
 * More page (UI layer, L5) — UI_GUIDELINES.md §6.
 * The hub for everything that doesn't earn a primary navigation slot, in two
 * groups: what you look at, and what you set up once.
 */

import { el, svgIcon } from '../utils/dom.js';

const GROUPS = {
  'Your garden': [
    { label: 'Records', hint: 'Everything ever logged, plant table, past days, Excel', path: '/records', icon: 'note' },
    { label: 'Tasks', hint: 'All jobs and the calendar', path: '/tasks', icon: 'calendar' },
    { label: 'Gallery', hint: 'Every photo, newest first', path: '/gallery', icon: 'camera' },
    { label: 'Notes', hint: 'Ideas and observations', path: '/notes', icon: 'note' },
  ],
  'Set up': [
    { label: 'Settings', hint: 'Backup, phone and computer, theme', path: '/settings', icon: 'gear' },
    { label: 'Locations', hint: 'Balconies, rooftop, beds', path: '/locations', icon: 'home' },
    { label: 'Care profiles', hint: 'How often to water and feed', path: '/care-profiles', icon: 'drop' },
  ],
};

/** @returns {HTMLElement} */
export function renderMorePage() {
  return el(
    'div',
    {},
    el('header', { className: 'page-header' }, el('h1', {}, 'More')),
    ...Object.entries(GROUPS).map(([title, entries]) =>
      el(
        'section',
        { className: 'page-section' },
        el('h2', { className: 'text-caption' }, title),
        el('div', { className: 'more-grid' }, ...entries.map(entryCard)),
      )),
  );
}

function entryCard(entry) {
  return el(
    'a',
    { className: 'card more-entry', href: `#${entry.path}` },
    svgIcon(entry.icon, { size: 24, className: 'timeline__icon' }),
    el(
      'div',
      {},
      el('h3', { className: 'plant-card__name' }, entry.label),
      el('p', { className: 'text-small text-muted' }, entry.hint),
    ),
  );
}
