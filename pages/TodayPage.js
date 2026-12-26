/**
 * Today page (UI layer, L5) — PHASE2_HANDOFF §5.1. The first screen: what to
 * water, feed, treat and do right now, loggable one-handed. Repaints its
 * sections in place on bus events (no page rebuild, no scroll jump).
 */

import { el, svgIcon, clear } from '../utils/dom.js';
import { bus } from '../hooks/bus.js';
import { logger } from '../utils/logger.js';
import { calendarDays } from '../utils/dates.js';
import { currentSeason } from '../config/climate.karachi.js';
import { logWithUndo } from '../components/logWithUndo.js';
import { feedFlow } from '../components/FertilizeDialog.js';
import { getToday } from '../services/todayService.js';
import { getBackupStatus } from '../services/backupService.js';
import { logEvent, logBulk } from '../services/careEventService.js';
import { completeTask, undoComplete } from '../services/taskSchedulerService.js';

const REFRESH_TOPICS = [
  'events:logged', 'plant:created', 'plant:updated', 'plant:deleted',
  'pest:observed', 'pest:resolved',
  'task:created', 'task:completed', 'task:deleted', 'task:skipped',
];

let activeUnsubs = [];
const opened = new Map(); // which groups the user opened or closed, kept while the app is open

function teardown() {
  for (const unsub of activeUnsubs) {
    unsub();
  }
  activeUnsubs = [];
}

/** @returns {HTMLElement} */
export function renderTodayPage() {
  teardown();

  const summary = el('div', {}, el('div', { className: 'skeleton' }));
  const banner = el('div', {});
  const sections = {
    water: el('section', { className: 'page-section' }),
    feed: el('section', { className: 'page-section' }),
    problems: el('section', { className: 'page-section' }),
    tasks: el('section', { className: 'page-section' }),
    untracked: el('section', { className: 'page-section' }),
    tomorrow: el('p', { className: 'text-small text-muted page-section' }),
  };
  const now = new Date();
  const season = currentSeason(now);
  const page = el(
    'div',
    {},
    el(
      'header',
      { className: 'page-header' },
      el(
        'div',
        { className: 'today-hero' },
        el('h1', {}, greeting(now)),
        el('p', { className: 'text-small text-muted' }, `${now.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} · ${season[0].toUpperCase()}${season.slice(1)} season`),
      ),
    ),
    summary,
    banner,
    // Two columns on wide screens (water | everything else); one column on phones.
    el(
      'div',
      { className: 'today-cols' },
      sections.water,
      el('div', {}, sections.tasks, sections.problems, sections.feed, sections.tomorrow, sections.untracked),
    ),
  );

  let paintId = 0;
  const paint = async () => {
    const id = ++paintId;
    try {
      const today = await getToday();
      if (id !== paintId) {
        return; // a newer paint is already on its way
      }
      paintToday(today, { summary, sections });
    } catch (error) {
      logger.error('Today failed to render', { error: error.message });
      clear(sections.water);
      sections.water.append(el('p', { className: 'text-small text-muted' }, `Unavailable: ${error.message}`));
    }
  };
  paint();
  paintBackupBanner(banner);

  let queued = 0;
  const repaint = () => { // a round of 20 plants is one repaint, not 20
    clearTimeout(queued);
    queued = setTimeout(paint, 60);
  };
  for (const topic of REFRESH_TOPICS) {
    activeUnsubs.push(bus.on(topic, repaint));
  }
  activeUnsubs.push(bus.on('route:changed', ({ path }) => {
    if (path !== '/') {
      teardown();
    }
  }));
  return page;
}

async function paintBackupBanner(banner) {
  try {
    const status = await getBackupStatus();
    if (status.reminderDue) {
      const ago = status.daysSince === null ? 'never been backed up' : `not been backed up for ${status.daysSince} days`;
      banner.append(
        el('a', { className: 'card today-banner', href: '#/settings' }, `Your garden data has ${ago} — Back up →`),
      );
    }
  } catch (error) {
    logger.warn('Backup banner check failed', { error: error.message });
  }
}

/** Time-of-day hello, in the gardener's voice. */
function greeting(date) {
  const hour = date.getHours();
  if (hour < 5 || hour >= 22) {
    return 'Late night';
  }
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

/** Progress ring; the value goes through the CSSOM because the CSP blocks inline style attributes. */
function ring(pct, done, total) {
  const node = el(
    'div',
    { className: 'today-ring', role: 'img', 'aria-label': `${done} of ${total} watered` },
    el('strong', {}, total ? `${done}/${total}` : '✓'),
  );
  node.style.setProperty('--pct', String(pct));
  return node;
}

function paintToday(today, { summary, sections }) {
  const { counts, tomorrow } = today;
  const allClear = !counts.water && !counts.feed && !counts.problems && !today.tasks.length;
  const done = counts.waterTotal - counts.water;
  const pct = counts.waterTotal ? Math.round((done / counts.waterTotal) * 100) : 100;
  const dueIds = today.water.groups.flatMap((group) => waterIds(group.items));

  summary.replaceChildren(
    allClear
      ? el('div', { className: 'card today-clear' }, svgIcon('leaf', { size: 32 }), el('strong', {}, 'All clear'), el('span', { className: 'text-small text-muted' }, 'Nothing needs you today. Enjoy the garden.'))
      : el(
        'div',
        { className: 'card today-hero-card' },
        ring(pct, done, counts.waterTotal),
        el(
          'div',
          { className: 'today-hero-card__text' },
          el('strong', {}, counts.water ? `${counts.water} ${counts.water === 1 ? 'plant needs' : 'plants need'} water` : 'Watering is done'),
          el('span', { className: 'text-small text-muted' }, counts.waterTotal ? `${done} of ${counts.waterTotal} watered today` : 'Nothing due right now'),
        ),
        dueIds.length
          ? el('button', { className: 'btn btn--primary today-hero-card__cta', onClick: () => waterAll(dueIds, `Watered ${dueIds.length} plants`) }, svgIcon('drop', { size: 20 }), `Water all ${dueIds.length}`)
          : null,
      ),
  );

  paintWater(sections.water, today.water);
  paintFeed(sections.feed, today.feed);
  paintProblems(sections.problems, today.problems);
  paintTasks(sections.tasks, today.tasks);
  paintUntracked(sections.untracked, today.water.noHistory, today.neverFed);

  const next = [
    tomorrow.water ? `${tomorrow.water} to water` : null,
    tomorrow.feed ? `${tomorrow.feed} to feed` : null,
  ].filter(Boolean);
  sections.tomorrow.textContent = next.length ? `Tomorrow: ${next.join(' · ')}` : '';
}

/** Heading + children into a section, or hide it when empty. */
function fill(section, title, ...children) {
  const kind = title.toLowerCase();
  const content = children.flat().filter(Boolean); // append(null) would print the word "null"
  clear(section);
  section.hidden = content.length === 0;
  if (!section.hidden) {
    section.append(el('span', { className: 'text-caption', dataset: { kind } }, title), ...content);
  }
}

function row(main, sub, action, { href, done, onClick } = {}) {
  const body = el(
    href ? 'a' : onClick ? 'button' : 'div',
    { className: `today-row__body${done ? ' today-row__body--done' : ''}`, href, type: onClick ? 'button' : null, onClick },
    el('span', {}, main),
    sub ? el('span', { className: 'text-small text-muted' }, sub) : null,
  );
  return el('div', { className: 'status-row' }, body, action);
}

function iconButton(icon, label, onClick) {
  return el('button', { className: 'btn today-act', 'aria-label': label, onClick }, svgIcon(icon, { size: 20 }));
}

const waterIds = (items) => items.filter((item) => !item.done).map((item) => item.plant.id);
const waterAll = (ids, message) => logWithUndo(() => logBulk(ids, 'watering'), message);

/** A card whose rows stay folded behind one line until asked for. */
function foldingCard(key, title, sub, action, rows, openAtFirst = false) {
  const isOpen = () => opened.get(key) ?? openAtFirst;
  const body = el('div', { className: 'today-fold__rows' }, ...rows);
  const toggle = el(
    'button',
    { type: 'button', className: 'today-fold__toggle' },
    el('span', { className: 'today-row__body' }, el('strong', {}, title), el('span', { className: 'text-small text-muted today-fold__names' }, sub)),
  );
  const sync = () => {
    body.hidden = !isOpen();
    toggle.setAttribute('aria-expanded', String(isOpen()));
  };
  toggle.addEventListener('click', () => {
    opened.set(key, !isOpen());
    sync();
  });
  sync();
  return el('div', { className: 'card today-group' }, el('div', { className: 'today-fold__head' }, toggle, action), body);
}

const namesOf = (plants) => plants.map((plant) => plant.name).join(', ');

/** One card per place, because that is how a watering round goes. */
function paintWater(section, { groups }) {
  const roomy = window.matchMedia('(min-width: 1000px)').matches;
  fill(section, 'WATER', ...groups.map((group) => {
    const ids = waterIds(group.items);
    const waiting = group.items.filter((item) => !item.done).map((item) => item.plant);
    return foldingCard(
      `place:${group.location}`,
      group.location,
      ids.length ? namesOf(waiting) : `All ${group.items.length} watered`,
      !ids.length
        ? svgIcon('check', { size: 20, className: 'today-done' })
        : groups.length > 1 // with a single place, the button above already does this
          ? el('button', { className: 'btn', onClick: () => waterAll(ids, `${group.location}: watered ${ids.length}`) }, svgIcon('drop', { size: 18 }), `Water ${ids.length}`)
          : null,
      group.items.map(({ plant, done, wateredAt, overdueDays }) =>
        row(
          plant.name,
          done
            ? `watered ${new Date(wateredAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
            : overdueDays > 0 ? `${overdueDays}d overdue` : 'due today',
          done ? svgIcon('check', { size: 20, className: 'today-done' })
            : iconButton('drop', `Water ${plant.name}`, () => logWithUndo(() => logEvent(plant.id, 'watering'), `Watered ${plant.name}`)),
          { href: `#/plants/${plant.id}`, done },
        )),
      roomy,
    );
  }));
}

/** Plants the app can't plan for yet: a one-time job, so it sits last and folded. */
function paintUntracked(section, noHistory, neverFed) {
  const ids = noHistory.map((plant) => plant.id);
  fill(
    section,
    'NOT TRACKED YET',
    ids.length
      ? foldingCard(
        'noHistory',
        `${ids.length} never watered in the app`,
        'Log one watering and reminders start',
        el('button', { className: 'btn', onClick: () => waterAll(ids, `Marked ${ids.length} plants watered`) }, 'Watered today'),
        noHistory.map((plant) => row(plant.name, null, iconButton('drop', `Water ${plant.name}`, () => logWithUndo(() => logEvent(plant.id, 'watering'), `Watered ${plant.name}`)), { href: `#/plants/${plant.id}` })),
      )
      : null,
    neverFed.length
      ? foldingCard(
        'neverFed',
        `${neverFed.length} never fed in the app`,
        'Log one feeding and reminders start',
        null,
        neverFed.map((plant) => row(plant.name, null, iconButton('leaf', `Log feeding for ${plant.name}`, () => feedFlow([plant.id], plant.name)), { href: `#/plants/${plant.id}` })),
      )
      : null,
  );
}

function paintFeed(section, groups) {
  fill(section, 'FEED', ...groups.map(({ location, items }) => foldingCard(
    `feed:${location}`,
    location,
    namesOf(items.map((item) => item.plant)),
    el('button', { className: 'btn', onClick: () => feedFlow(items.map((item) => item.plant.id), items.length === 1 ? items[0].plant.name : null) }, svgIcon('leaf', { size: 18 }), `Feed ${items.length}`),
    items.map(({ plant, overdueDays, lastAt }) =>
      row(
        plant.name,
        `${overdueDays > 0 ? `${overdueDays}d overdue` : 'due today'} · ${lastAt ? `fed ${calendarDays(lastAt)}d ago` : 'never fed'}`,
        iconButton('leaf', `Log feeding for ${plant.name}`, () => feedFlow([plant.id], plant.name)),
        { href: `#/plants/${plant.id}` },
      )),
  )));
}

function paintProblems(section, problems) {
  const rows = problems.map(({ pest, names, treatedAt, outcomePending }) =>
    row(
      `${names.join(', ')} — ${pest.pestType} (${pest.severity})`,
      treatedAt
        ? `treated ${calendarDays(treatedAt)}d ago${outcomePending ? ' · outcome?' : ''}`
        : 'not treated yet',
      el('span', { className: 'text-muted' }, '›'),
      { href: `#/plants/${pest.plantIds[0]}` },
    ));
  fill(
    section,
    'PROBLEMS',
    rows.length > 3
      ? foldingCard('problems', `${rows.length} to check`, [...new Set(problems.map(({ pest }) => pest.pestType))].join(', '), null, rows)
      : rows.length ? el('div', { className: 'card today-group' }, ...rows) : null,
  );
}

function paintTasks(section, tasks) {
  fill(
    section,
    'TASKS',
    tasks.length
      ? el(
        'div',
        { className: 'card today-group' },
        ...tasks.map((task) => {
          const late = calendarDays(task.dueAt);
          return row(
            task.title,
            late > 0 ? `${late}d overdue` : 'due today',
            iconButton('check', `Complete ${task.title}`, () =>
              logWithUndo(() => completeTask(task.id), `${task.title} done`, ({ task: done }) => undoComplete(done.id))),
          );
        }),
      )
      : null,
  );
}
