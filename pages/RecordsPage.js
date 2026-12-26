/**
 * Records page (UI layer, L5). The garden's record book, made for a computer
 * and usable on a phone. Three views: Journal (everything ever logged, with
 * filters and corrections), Plants (one table, edited in place) and Catch up
 * (tick what was done on past days).
 */

import { el, svgIcon, clear } from '../utils/dom.js';
import { bus } from '../hooks/bus.js';
import { logger } from '../utils/logger.js';
import { relativeDate, localDateString } from '../utils/dates.js';
import { EVENT_TYPES, PLANT_CATEGORIES, PLANT_STATUSES } from '../config/registries.js';
import { showToast } from '../components/Toast.js';
import { logWithUndo } from '../components/logWithUndo.js';
import { triggerDownload } from '../components/fileTransfer.js';
import { listPlants, updatePlant } from '../services/plantService.js';
import { listLocations } from '../services/locationsService.js';
import { resolveWateringSchedules } from '../services/careProfileService.js';
import { deleteEvent, restoreEvent, undoBatch, LINKED_EVENT_TYPES } from '../services/careEventService.js';
import { listJournal, countsByDay, logCatchUp, toCsv } from '../services/recordsService.js';

const VIEWS = { journal: ['Journal', journalView], plants: ['Plants', plantsView], catchup: ['Catch up', catchUpView] };
const JOURNAL_PAGE = 100;

let view = 'journal'; // remembered while the app is open
let unsubs = [];

function teardown() {
  unsubs.forEach((unsub) => unsub());
  unsubs = [];
}

/** Repaint `paint` whenever one of the topics fires, until the view or page changes. */
function listen(topics, paint) {
  topics.forEach((topic) => unsubs.push(bus.on(topic, paint)));
}

/** @returns {HTMLElement} */
export function renderRecordsPage() {
  const body = el('div', {});
  const tabs = Object.entries(VIEWS).map(([key, [label]]) =>
    el('button', { type: 'button', className: 'btn chip-btn', dataset: { view: key }, onClick: () => show(key) }, label));

  const show = (key) => {
    view = key;
    teardown();
    unsubs.push(bus.on('route:changed', ({ path }) => path !== '/records' && teardown()));
    tabs.forEach((tab) => tab.setAttribute('aria-pressed', String(tab.dataset.view === key)));
    body.replaceChildren(VIEWS[key][1]());
  };
  show(view);

  return el(
    'div',
    {},
    el('header', { className: 'page-header page-header--split' }, el('h1', {}, 'Records'), el('div', { className: 'chip-row' }, ...tabs)),
    body,
  );
}

/** Wrap an async painter: newest call wins, failures are shown in place. */
function painter(region, load) {
  let latest = 0;
  return async () => {
    const id = ++latest;
    try {
      const apply = await load();
      if (id === latest) {
        apply();
      }
    } catch (error) {
      logger.error('Records failed to load', { error: error.message });
      clear(region);
      region.append(el('p', { className: 'card' }, `Could not load records: ${error.message}`));
    }
  };
}

function select(label, options, value, onChange) {
  const control = el(
    'select',
    { className: 'field__control', 'aria-label': label, onChange: () => onChange(control.value) },
    ...options.map(([key, text]) => el('option', { value: key }, text)),
  );
  control.value = value;
  return control;
}

function exportCsv(name, rows) {
  triggerDownload(new Blob([toCsv(rows)], { type: 'text/csv' }), `gardenos-${name}-${localDateString()}.csv`);
  showToast('Spreadsheet saved to Downloads');
}

const exportButton = (onClick) => el('button', { type: 'button', className: 'btn', onClick }, 'Export to Excel');
const dayLabel = (date, options = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) => date.toLocaleDateString('en-GB', options);

/* ---- Journal ---- */

function journalView() {
  const filters = { plantId: '', type: '', from: '', to: '', search: '' };
  let shown = JOURNAL_PAGE;
  let rows = [];
  const region = el('div', {});
  const summary = el('span', { className: 'text-small text-muted', role: 'status' });

  const set = (key) => (value) => {
    filters[key] = value;
    shown = JOURNAL_PAGE;
    paint();
  };
  const dateInput = (key, label) =>
    el('label', { className: 'records-date text-small' }, label, el('input', { type: 'date', className: 'field__control', max: localDateString(), onChange: (event) => set(key)(event.target.value) }));

  const plantSelect = select('Plant', [['', 'All plants']], '', set('plantId'));
  listPlants({ status: null }).then((plants) => {
    plantSelect.append(...plants.map((plant) => el('option', { value: plant.id }, plant.name)));
  });

  const paint = painter(region, async () => {
    const loaded = await listJournal(filters);
    return () => {
      rows = loaded;
      summary.textContent = `${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}`;
      draw();
    };
  });

  function draw() {
    clear(region);
    if (!rows.length) {
      region.append(el('p', { className: 'card' }, Object.values(filters).some(Boolean)
        ? 'Nothing matches those filters.'
        : 'Nothing logged yet. Log care from Today, or use Catch up for past days.'));
      return;
    }
    const slots = [];
    const list = el('div', { className: 'card journal' });
    let day = '';
    let rounds = new Map(); // this day's plain entries by type: nine waterings read as one round
    for (const row of rows.slice(0, shown)) {
      const label = dayLabel(new Date(row.occurredAt));
      if (label !== day) {
        day = label;
        rounds = new Map();
        list.append(el('h2', { className: 'journal__day' }, label));
      }
      const plain = !row.details && !LINKED_EVENT_TYPES.includes(row.type);
      const round = plain ? rounds.get(row.type) : null;
      if (round) {
        round.push(row);
        continue;
      }
      const slot = el('div', {});
      const entries = [row];
      if (plain) {
        rounds.set(row.type, entries);
      }
      slots.push([slot, entries, `${label}:${row.type}`]);
      list.append(slot);
    }
    for (const [slot, entries, key] of slots) {
      slot.append(entries.length > 1 ? roundOf(entries, key) : journalRow(entries[0]));
    }
    region.append(list);
    if (rows.length > shown) {
      region.append(el('button', { type: 'button', className: 'btn', onClick: () => { shown += JOURNAL_PAGE; draw(); } }, `Show more (${rows.length - shown} left)`));
    }
  }

  paint();
  listen(['events:logged', 'plant:updated', 'plant:deleted'], paint);
  return el(
    'div',
    {},
    el(
      'div',
      { className: 'records-bar' },
      el('input', { type: 'search', className: 'field__control', placeholder: 'Search notes, products, plants…', 'aria-label': 'Search the journal', onInput: (event) => set('search')(event.target.value) }),
      el(
        'details',
        { className: 'filter-details' },
        el('summary', { className: 'btn' }, 'Filters'),
        el(
          'div',
          { className: 'filter-details__body' },
          plantSelect,
          select('Type', [['', 'All types'], ...Object.entries(EVENT_TYPES).map(([key, spec]) => [key, spec.label])], '', set('type')),
          dateInput('from', 'From'),
          dateInput('to', 'To'),
        ),
      ),
    ),
    el('div', { className: 'records-bar records-bar--foot' }, summary, exportButton(() => exportCsv('journal', [
      ['Date', 'Time', 'Plant', 'Type', 'Details'],
      ...rows.map((row) => {
        const date = new Date(row.occurredAt);
        return [localDateString(date), date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }), row.plantName, row.label, row.details];
      }),
    ]))),
    region,
  );
}

const openRounds = new Set(); // rounds the user unfolded, kept across repaints
const typeIcon = (row) => svgIcon(EVENT_TYPES[row.type]?.icon ?? 'note', { size: 18, className: 'timeline__icon' });

/** Many plants, same care, same day: one line that unfolds. */
function roundOf(entries, key) {
  const names = [...new Set(entries.map((row) => row.plantName))];
  const node = el(
    'details',
    { className: 'journal__round', open: openRounds.has(key) ? '' : null },
    el(
      'summary',
      {},
      el('span', { className: 'journal__what' }, typeIcon(entries[0]), `${entries[0].label} · ${names.length} ${names.length === 1 ? 'plant' : 'plants'}`),
      el('span', { className: 'text-small text-muted journal__names' }, names.join(', ')),
    ),
    ...entries.map(journalRow),
  );
  node.addEventListener('toggle', () => openRounds[node.open ? 'add' : 'delete'](key));
  return node;
}

function journalRow(row) {
  return el(
    'div',
    { className: 'journal__row' },
    el('span', { className: 'text-small text-muted' }, new Date(row.occurredAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })),
    el('span', { className: 'journal__what' }, typeIcon(row), row.label),
    el('a', { href: `#/plants/${row.plantId}` }, row.plantName),
    el('span', { className: 'journal__details text-muted' }, row.details),
    LINKED_EVENT_TYPES.includes(row.type)
      ? el('span', {})
      : el('button', {
        type: 'button',
        className: 'btn btn--ghost journal__remove',
        'aria-label': `Remove ${row.label} of ${row.plantName}`,
        title: 'Remove this entry',
        onClick: () => logWithUndo(() => deleteEvent(row.id), `Removed: ${row.label}, ${row.plantName}`, () => restoreEvent(row.id)),
      }, '✕'),
  );
}

/* ---- Plants table ---- */

const nextWaterText = (schedule) => {
  if (!schedule) {
    return 'No schedule';
  }
  if (schedule.neverWatered) {
    return 'Not watered yet';
  }
  const { daysUntil } = schedule;
  return daysUntil < 0 ? `${-daysUntil}d overdue` : daysUntil === 0 ? 'Today' : `In ${daysUntil}d`;
};

const COLUMNS = [
  { key: 'name', label: 'Plant', value: (p) => p.name.toLowerCase() },
  { key: 'category', label: 'Category', value: (p) => PLANT_CATEGORIES[p.category]?.label ?? '' },
  { key: 'location', label: 'Location', value: (p, s, places) => places.get(p.locationId) ?? '' },
  { key: 'status', label: 'Status', value: (p) => p.status },
  { key: 'every', label: 'Water every (days)', value: (p, s) => s?.everyDays ?? Infinity },
  { key: 'next', label: 'Next water', value: (p, s) => (!s || s.neverWatered ? Infinity : s.daysUntil) },
  { key: 'watered', label: 'Last watered', value: (p) => p.derived.lastWateredAt ?? '' },
  { key: 'fed', label: 'Last fed', value: (p) => p.derived.lastFertilizedAt ?? '' },
  { key: 'logs', label: 'Logs', value: (p) => p.derived.eventCount },
];

function plantsView() {
  const state = { search: '', status: 'active', sort: 'name', down: false };
  const region = el('div', { className: 'table-wrap' });
  let data = { plants: [], schedules: new Map(), places: new Map() };

  const paint = painter(region, async () => {
    const [plants, locations] = await Promise.all([
      listPlants({ status: state.status || null, search: state.search }),
      listLocations(),
    ]);
    const schedules = await resolveWateringSchedules(plants);
    return () => {
      data = { plants, schedules, places: new Map(locations.map((place) => [place.id, place.name])) };
      draw();
    };
  });

  const sorted = () => {
    const { value } = COLUMNS.find((column) => column.key === state.sort);
    const of = (plant) => value(plant, data.schedules.get(plant.id), data.places);
    return [...data.plants].sort((a, b) => {
      const [x, y] = [of(a), of(b)];
      return (x < y ? -1 : x > y ? 1 : 0) * (state.down ? -1 : 1) || a.name.localeCompare(b.name);
    });
  };

  function draw() {
    // Saving a cell repaints the table; put the cursor back where it was.
    const focused = region.contains(document.activeElement) ? document.activeElement.dataset.cell : null;
    region.replaceChildren(
      data.plants.length
        ? el(
          'table',
          { className: 'data-table' },
          el('thead', {}, el('tr', {}, ...COLUMNS.map(header))),
          el('tbody', {}, ...sorted().map(row)),
        )
        : el('p', { className: 'card' }, 'No plants match.'),
    );
    if (focused) {
      region.querySelector(`[data-cell="${CSS.escape(focused)}"]`)?.focus();
    }
  }

  function header({ key, label }) {
    const active = state.sort === key;
    return el(
      'th',
      { scope: 'col', 'aria-sort': active ? (state.down ? 'descending' : 'ascending') : null },
      el('button', {
        type: 'button',
        dataset: { cell: `head:${key}` },
        onClick: () => {
          state.down = active && !state.down;
          state.sort = key;
          draw();
        },
      }, label, active ? (state.down ? ' ▼' : ' ▲') : ''),
    );
  }

  function row(plant) {
    const schedule = data.schedules.get(plant.id);
    const save = (patch, before) => logWithUndo(() => updatePlant(plant.id, patch), `${plant.name} saved`, () => updatePlant(plant.id, before));
    const cell = (control, name) => {
      control.dataset.cell = `${plant.id}:${name}`;
      control.classList.add('data-table__edit');
      return el('td', {}, control);
    };
    const choice = (label, field, options) =>
      cell(select(`${label} of ${plant.name}`, options, plant[field] ?? '', (value) => save({ [field]: value || null }, { [field]: plant[field] })), field);

    const own = plant.careOverrides?.wateringEveryDays;
    const every = el('input', {
      type: 'number',
      min: '1',
      className: 'field__control',
      'aria-label': `Water ${plant.name} every how many days`,
      value: own ?? '',
      placeholder: schedule ? `${schedule.everyDays} (auto)` : 'not set',
      onChange: () => {
        const { wateringEveryDays, ...rest } = plant.careOverrides ?? {};
        const days = Number(every.value);
        if (every.value !== '' && !(Number.isInteger(days) && days >= 1)) {
          showToast('Enter whole days, 1 or more. Leave empty to use the care profile.');
          every.value = wateringEveryDays ?? '';
          return;
        }
        save({ careOverrides: every.value === '' ? rest : { ...rest, wateringEveryDays: days } }, { careOverrides: plant.careOverrides });
      },
    });
    const overdue = schedule && !schedule.neverWatered && schedule.daysUntil < 0;
    return el(
      'tr',
      {},
      el('th', { scope: 'row' }, el('a', { href: `#/plants/${plant.id}`, dataset: { cell: `${plant.id}:name` } }, plant.name)),
      choice('Category', 'category', [['', '—'], ...Object.entries(PLANT_CATEGORIES).map(([key, spec]) => [key, spec.label])]),
      choice('Location', 'locationId', [['', '—'], ...data.places]),
      choice('Status', 'status', Object.entries(PLANT_STATUSES).map(([key, spec]) => [key, spec.label])),
      cell(every, 'every'),
      el('td', { className: overdue ? 'plant-card__due--overdue' : '' }, nextWaterText(schedule)),
      el('td', {}, relativeDate(plant.derived.lastWateredAt)),
      el('td', {}, relativeDate(plant.derived.lastFertilizedAt)),
      el('td', {}, String(plant.derived.eventCount)),
    );
  }

  paint();
  listen(['events:logged', 'plant:created', 'plant:updated', 'plant:archived', 'plant:deleted'], paint);
  const day = (iso) => (iso ? localDateString(new Date(iso)) : '');
  return el(
    'div',
    {},
    el(
      'div',
      { className: 'records-bar' },
      el('input', { type: 'search', className: 'field__control', placeholder: 'Search plants…', 'aria-label': 'Search plants', onInput: (event) => { state.search = event.target.value; paint(); } }),
      select('Status', [['active', 'Active plants'], ['', 'All plants'], ...Object.entries(PLANT_STATUSES).filter(([key]) => key !== 'active').map(([key, spec]) => [key, spec.label])], 'active', (value) => { state.status = value; paint(); }),
      el('a', { className: 'btn', href: '#/plants/new' }, 'Add plant'),
      exportButton(() => exportCsv('plants', [
        ['Plant', 'Botanical name', 'Category', 'Location', 'Status', 'Water every (days)', 'Last watered', 'Last fed', 'Logs'],
        ...sorted().map((p) => [
          p.name, p.botanicalName, PLANT_CATEGORIES[p.category]?.label ?? '', data.places.get(p.locationId) ?? '', PLANT_STATUSES[p.status].label,
          data.schedules.get(p.id)?.everyDays ?? '', day(p.derived.lastWateredAt), day(p.derived.lastFertilizedAt), p.derived.eventCount,
        ]),
      ])),
    ),
    region,
  );
}

/* ---- Catch up ---- */

function catchUpView() {
  const days = window.matchMedia('(min-width: 1000px)').matches ? 14 : 5;
  const types = Object.entries(EVENT_TYPES).filter(([, spec]) => spec.quickLog || spec.derivedField);
  const picked = new Set();
  let type = 'watering';
  let page = 0; // 0 = ending today, 1 = the span before it…
  let grid = { plants: [], counts: new Map(), dates: [] };
  const region = el('div', { className: 'table-wrap' });

  const isPast = (offset) => {
    const date = new Date();
    date.setDate(date.getDate() - offset); // calendar arithmetic, safe across clock changes
    return date;
  };
  const paint = painter(region, async () => {
    const dates = Array.from({ length: days }, (_, i) => isPast(page * days + days - 1 - i));
    const [plants, counts] = await Promise.all([
      listPlants(),
      countsByDay(type, localDateString(dates[0]), localDateString(dates.at(-1))),
    ]);
    return () => {
      grid = { plants, counts, dates };
      draw();
    };
  });

  const saveButton = el('button', { type: 'button', className: 'btn btn--primary', onClick: async () => {
    const cells = [...picked].map((key) => ({ plantId: key.split('|')[0], date: key.split('|')[1] }));
    saveButton.disabled = true;
    await logWithUndo(
      async () => {
        const batchIds = await logCatchUp(type, cells);
        picked.clear();
        return batchIds;
      },
      `Saved ${cells.length} ${cells.length === 1 ? 'entry' : 'entries'}`,
      (batchIds) => Promise.all(batchIds.map((batchId) => undoBatch(batchId))),
    );
    paint();
  } });
  const clearButton = el('button', { type: 'button', className: 'btn', onClick: () => { picked.clear(); draw(); } }, 'Clear');
  const nextButton = el('button', { type: 'button', className: 'btn', onClick: () => { page -= 1; paint(); } }, 'Later →');
  const typeSelect = select('What was done', types.map(([key, spec]) => [key, spec.label]), type, (value) => {
    if (picked.size) {
      showToast('Save or clear your ticks before changing what you are logging');
      typeSelect.value = type;
      return;
    }
    type = value;
    paint();
  });

  const syncBar = () => {
    saveButton.textContent = picked.size ? `Save ${picked.size} ${picked.size === 1 ? 'entry' : 'entries'}` : 'Tick days to log';
    saveButton.disabled = picked.size === 0;
    clearButton.disabled = picked.size === 0;
    nextButton.disabled = page === 0;
  };

  function draw() {
    const { plants, counts, dates } = grid;
    const boxes = new Map(); // date → free checkboxes, for "tick the whole day"
    const verb = EVENT_TYPES[type].label;
    const body = plants.map((plant) =>
      el(
        'tr',
        {},
        el('th', { scope: 'row' }, el('a', { href: `#/plants/${plant.id}` }, plant.name)),
        ...dates.map((date) => {
          const key = `${plant.id}|${localDateString(date)}`;
          const done = counts.get(key);
          if (done) {
            return el('td', { className: 'catchup__done' }, el('span', { role: 'img', 'aria-label': `${verb} already logged` }, done > 1 ? `✓${done}` : '✓'));
          }
          const box = el('input', { type: 'checkbox', 'aria-label': `${verb}: ${plant.name}, ${dayLabel(date)}`, onChange: () => { box.checked ? picked.add(key) : picked.delete(key); syncBar(); } });
          box.checked = picked.has(key);
          boxes.set(localDateString(date), [...(boxes.get(localDateString(date)) ?? []), [box, key]]);
          return el('td', {}, el('label', { className: 'catchup__cell' }, box));
        }),
      ));
    const head = dates.map((date) =>
      el('th', { scope: 'col' }, el('button', {
        type: 'button',
        title: 'Tick every plant for this day',
        'aria-label': `Tick every plant for ${dayLabel(date)}`,
        onClick: () => {
          const free = boxes.get(localDateString(date)) ?? [];
          const on = free.some(([box]) => !box.checked);
          for (const [box, key] of free) {
            box.checked = on;
            on ? picked.add(key) : picked.delete(key);
          }
          syncBar();
        },
      }, el('span', { className: 'text-small text-muted' }, dayLabel(date, { weekday: 'short' })), el('span', {}, dayLabel(date, days > 7 ? { day: 'numeric', month: 'short' } : { day: 'numeric' })))));
    region.replaceChildren(
      plants.length
        ? el('table', { className: 'data-table catchup' }, el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Plant'), ...head)), el('tbody', {}, ...body))
        : el('p', { className: 'card' }, 'No active plants yet.'),
    );
    syncBar();
  }

  paint();
  listen(['events:logged', 'plant:created', 'plant:updated', 'plant:archived', 'plant:deleted'], paint);
  return el(
    'div',
    {},
    el(
      'div',
      { className: 'records-bar' },
      typeSelect,
      el('button', { type: 'button', className: 'btn', onClick: () => { page += 1; paint(); } }, '← Earlier'),
      nextButton,
      clearButton,
      saveButton,
    ),
    el('p', { className: 'text-small text-muted' }, 'Tick what was done on each day, or tap a date to tick every plant. ✓ is already logged.'),
    region,
  );
}
