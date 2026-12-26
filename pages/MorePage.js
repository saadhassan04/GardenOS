/**
 * More page (UI layer, L5) — UI_GUIDELINES.md §6.
 * The hub for everything that doesn't earn a primary navigation slot:
 * notes, locations, settings, diagnostics. Keeps the bottom bar at five.
 */

import { el, svgIcon } from '../utils/dom.js';

const ENTRIES = [
  { label: 'Records', hint: 'Full journal, plant table, catch up on past days, Excel', path: '/records', icon: 'note' },
  { label: 'Dashboard', hint: 'How the garden is doing: numbers and charts', path: '/dashboard', icon: 'grid' },
  { label: 'Gallery', hint: 'Every photo, newest first', path: '/gallery', icon: 'camera' },
  { label: 'Notes', hint: 'Garden journal, tags, plant links', path: '/notes', icon: 'note' },
  { label: 'Locations', hint: 'Balconies, rooftop, beds', path: '/locations', icon: 'home' },
  { label: 'Care profiles', hint: 'Watering & feeding templates', path: '/care-profiles', icon: 'drop' },
  { label: 'Settings', hint: 'Send garden to computer, restore, theme', path: '/settings', icon: 'gear' },
  { label: 'Diagnostics', hint: 'Database, migrations, session log', path: '/diagnostics', icon: 'spray' },
];

/** @returns {HTMLElement} */
export function renderMorePage() {
  return el(
    'div',
    {},
    el('header', { className: 'page-header' }, el('h1', {}, 'More')),
    el(
      'div',
      { className: 'stack' },
      ...ENTRIES.map((entry) =>
        el(
          'a',
          { className: 'card note-card__head more-entry', href: `#${entry.path}` },
          el(
            'div',
            { className: 'more-entry__body' },
            svgIcon(entry.icon, { size: 24, className: 'timeline__icon' }),
            el(
              'div',
              {},
              el('h3', { className: 'plant-card__name' }, entry.label),
              el('p', { className: 'text-small text-muted' }, entry.hint),
            ),
          ),
          el('span', { className: 'text-muted' }, '›'),
        ),
      ),
    ),
  );
}
