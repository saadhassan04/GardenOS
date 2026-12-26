/**
 * Plants page (UI layer, L5) — FR-1.4, T-033.
 * Searchable, filterable, sortable list of the whole collection.
 */

import { el, svgIcon, clear } from '../utils/dom.js';
import { listPlants } from '../services/plantService.js';
import { listActivePests } from '../services/pestService.js';
import { listLocations } from '../services/locationsService.js';
import { resolveWateringSchedules } from '../services/careProfileService.js';
import { logEvent, logBulk, undoBatch } from '../services/careEventService.js';
import { renderPlantCard } from '../components/PlantCard.js';
import { showToast } from '../components/Toast.js';
import { eventFormDialog } from '../components/EventFormDialog.js';
import { feedFlow } from '../components/FertilizeDialog.js';
import { renderPlantDetailPage } from './PlantDetailPage.js';
import { bus } from '../hooks/bus.js';
import { logger } from '../utils/logger.js';
import { PLANT_CATEGORIES, PLANT_STATUSES, EVENT_TYPES } from '../config/registries.js';

const REFRESH_TOPICS = ['events:logged', 'plant:updated', 'plant:archived', 'plant:deleted'];
let unsubs = [];
let openPlantId = null; // the plant shown beside the list, kept while the app is open

/** @returns {HTMLElement} */
export function renderPlantsPage() {
  unsubs.forEach((unsub) => unsub());
  const page = el('div', {});
  const chips = [];
  const state = {
    status: 'active',
    category: '',
    locationId: '',
    search: '',
    sort: 'name',
    watering: '',
    pest: false,
    selectMode: false,
    selected: new Set(),
  };

  const selectToggle = el(
    'button',
    {
      className: 'btn',
      'aria-pressed': 'false',
      onClick: () => {
        state.selectMode = !state.selectMode;
        state.selected.clear();
        selectToggle.setAttribute('aria-pressed', String(state.selectMode));
        selectToggle.textContent = state.selectMode ? 'Done' : 'Select';
        refresh();
      },
    },
    'Select',
  );

  page.append(
    el(
      'header',
      { className: 'page-header page-header--split' },
      el('h1', {}, 'Plants'),
      el(
        'div',
        { className: 'dialog__actions' },
        selectToggle,
        el(
          'a',
          { className: 'btn btn--primary', href: '#/plants/new' },
          svgIcon('plus', { size: 20 }),
          'Add plant',
        ),
      ),
    ),
  );

  const searchInput = el('input', {
    className: 'field__control',
    type: 'search',
    placeholder: 'Search plants…',
    'aria-label': 'Search plants',
    onInput: (event) => {
      state.search = event.target.value;
      refresh();
    },
  });

  const categorySelect = filterSelect('Category', [['', 'All categories'], ...Object.entries(PLANT_CATEGORIES).map(([key, spec]) => [key, spec.label])], (value) => {
    state.category = value;
    refresh();
  });

  const statusSelect = filterSelect('Status', Object.entries(PLANT_STATUSES).map(([key, spec]) => [key, spec.label]), (value) => {
    state.status = value;
    refresh();
  });

  // Location filter: options arrive async from the locations store.
  const locationSelect = filterSelect('Location', [['', 'All locations']], (value) => {
    state.locationId = value;
    refresh();
  });
  listLocations().then((locations) => {
    for (const location of locations) {
      locationSelect.append(el('option', { value: location.id }, location.name));
    }
  });

  const sortSelect = filterSelect('Sort', [['name', 'By name'], ['newest', 'Newest first']], (value) => {
    state.sort = value;
    refresh();
  });

  // Watering filter is applied client-side: it depends on the schedules the
  // list resolves after loading, not on an indexed field.
  const wateringSelect = filterSelect('Watering', [['', 'All plants'], ['due', 'Due for watering']], (value) => {
    state.watering = value;
    refresh();
  });

  page.append(
    el(
      'div',
      { className: 'filter-bar' },
      searchInput,
      el(
        'div',
        { className: 'chip-row filter-bar__chips' },
        quickChip('Due today', 'due'),
        quickChip('Has pest', 'pest'),
        el(
          'details',
          { className: 'filter-details' },
          el('summary', { className: 'btn' }, 'Filters'),
          el('div', { className: 'filter-details__body' }, categorySelect, locationSelect, statusSelect, wateringSelect, sortSelect),
        ),
      ),
    ),
  );

  /** Toggle chip for a common filter; `due` shares state with the Watering select. */
  function quickChip(label, key) {
    const isOn = () => (key === 'due' ? state.watering === 'due' : state.pest);
    const chip = el('button', {
      type: 'button',
      className: 'btn chip-btn',
      'aria-pressed': String(isOn()),
      onClick: () => {
        if (key === 'due') {
          state.watering = isOn() ? '' : 'due';
          wateringSelect.value = state.watering;
        } else {
          state.pest = !state.pest;
        }
        refresh();
      },
    }, label);
    chips.push({ chip, isOn });
    return chip;
  }

  const listRegion = el('div', { className: 'plant-grid' });
  const actionBar = el('div', { className: 'action-bar', hidden: '' });
  const detailPane = el('aside', { className: 'plants-split__detail', 'aria-label': 'Plant details' });
  page.append(el('div', { className: 'plants-split' }, listRegion, detailPane), actionBar);

  // Wide screens: a plant opens beside the list instead of replacing it.
  const wide = window.matchMedia('(min-width: 1100px)');
  listRegion.addEventListener('click', (event) => {
    const link = event.target.closest('.plant-card__link');
    if (link && wide.matches && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault();
      openPlantId = link.dataset.plantId;
      markOpen();
      showDetail();
    }
  });
  const markOpen = () => {
    for (const link of listRegion.querySelectorAll('.plant-card__link')) {
      const open = wide.matches && link.dataset.plantId === openPlantId;
      link.closest('.plant-card').classList.toggle('plant-card--open', open);
      link.setAttribute('aria-current', String(open));
    }
  };
  const showDetail = async () => {
    const id = openPlantId;
    const content = id && wide.matches
      ? await renderPlantDetailPage({ params: { id } })
      : el('p', { className: 'card text-muted' }, 'Pick a plant to see its photos, history and care.');
    if (id === openPlantId) {
      detailPane.replaceChildren(content);
      detailPane.scrollTop = 0;
    }
  };
  showDetail();
  unsubs = REFRESH_TOPICS.map((topic) => bus.on(topic, () => refresh()));
  unsubs.push(bus.on('plant:deleted', ({ plantId }) => {
    if (plantId === openPlantId) {
      openPlantId = null;
      showDetail();
    }
  }));
  unsubs.push(bus.on('route:changed', ({ path }) => {
    if (path !== '/plants') {
      unsubs.forEach((unsub) => unsub());
      unsubs = [];
    }
  }));

  async function refresh() {
    try {
      const loaded = await listPlants({
        status: state.status,
        category: state.category || null,
        locationId: state.locationId || null,
        search: state.search,
        sort: state.sort,
      });
      // One profile read for the whole page, not one per card.
      const schedules = await resolveWateringSchedules(loaded);
      const pestPlantIds = new Set((await listActivePests()).flatMap((pest) => pest.plantIds));
      for (const { chip, isOn } of chips) {
        chip.setAttribute('aria-pressed', String(isOn()));
      }
      const plants = loaded
        .filter((plant) => state.watering !== 'due' || isDue(schedules.get(plant.id)))
        .filter((plant) => !state.pest || pestPlantIds.has(plant.id));

      clear(listRegion);
      if (plants.length === 0) {
        listRegion.append(renderEmptyState(loaded.length));
        renderActionBar();
        return;
      }
      listRegion.append(
        ...plants.map((plant) =>
          renderPlantCard(plant, {
            selectable: state.selectMode,
            selected: state.selected.has(plant.id),
            schedule: schedules.get(plant.id) ?? null,
            hasPest: pestPlantIds.has(plant.id),
            onLogWatering: logWatering,
            onToggle: (id) => {
              if (state.selected.has(id)) {
                state.selected.delete(id);
              } else {
                state.selected.add(id);
              }
              refresh();
            },
          }),
        ),
      );
      if (!openPlantId && wide.matches) { // no half-empty page: start with the first plant
        openPlantId = plants[0].id;
        showDetail();
      }
      markOpen();
      renderActionBar();
    } catch (error) {
      logger.error('Plant list failed to load', { error: error.message });
      clear(listRegion);
      listRegion.append(el('div', { className: 'card' }, `Could not load plants: ${error.message}`));
    }
  }

  /**
   * @param {number} loadedCount plants before the client-side watering filter
   * @returns {HTMLElement}
   */
  function renderEmptyState(loadedCount) {
    if ((state.watering === 'due' || state.pest) && loadedCount > 0) {
      return el(
        'div',
        { className: 'card empty-state' },
        el('p', {}, state.pest && state.watering !== 'due' ? 'No plants with active pests. Lucky you.' : 'Nothing needs watering. The garden approves.'),
      );
    }
    const filtered = state.search || state.category || state.locationId;
    return el(
      'div',
      { className: 'card empty-state' },
      el('p', {}, filtered ? 'No plants match those filters.' : 'No plants yet.'),
      filtered
        ? null
        : el('a', { className: 'btn btn--primary', href: '#/plants/new' }, 'Add your first plant'),
    );
  }

  /** One-tap watering from a card, with the same Undo affordance as bulk. */
  async function logWatering(plant) {
    try {
      const { batchId } = await logEvent(plant.id, 'watering');
      showToast(`${plant.name} watered`, {
        actionLabel: 'Undo',
        onAction: async () => {
          await undoBatch(batchId);
          showToast('Undone');
          refresh();
        },
      });
      refresh();
    } catch (error) {
      logger.error('Watering log failed', { error: error.message });
      showToast(`Could not log watering: ${error.message}`);
    }
  }

  /** Bulk action bar (US-A2): visible only in select mode with a selection. */
  function renderActionBar() {
    clear(actionBar);
    if (!state.selectMode || state.selected.size === 0) {
      actionBar.setAttribute('hidden', '');
      return;
    }
    actionBar.removeAttribute('hidden');

    const exitSelectMode = () => {
      state.selectMode = false;
      state.selected.clear();
      selectToggle.setAttribute('aria-pressed', 'false');
      selectToggle.textContent = 'Select';
      refresh();
    };

    const runBulk = async (type, options = {}) => {
      const plantIds = [...state.selected];
      try {
        const { batchId } = await logBulk(plantIds, type, options);
        showToast(`${EVENT_TYPES[type].label} logged for ${plantIds.length} plants`, {
          actionLabel: 'Undo',
          onAction: async () => {
            await undoBatch(batchId);
            showToast('Undone');
            refresh();
          },
        });
        exitSelectMode();
      } catch (error) {
        logger.error('Bulk log failed', { error: error.message });
        showToast(`Could not log: ${error.message}`);
      }
    };

    actionBar.append(
      el('span', { className: 'text-small' }, `${state.selected.size} selected`),
      el('button', { className: 'btn', onClick: () => runBulk('watering') }, svgIcon('drop', { size: 20 }), 'Water'),
      el('button', { className: 'btn', onClick: async () => { if (await feedFlow([...state.selected])) { exitSelectMode(); } } }, svgIcon('leaf', { size: 20 }), 'Fertilize'),
      el(
        'button',
        {
          className: 'btn btn--ghost',
          onClick: async () => {
            const entry = await eventFormDialog({ title: `Log for ${state.selected.size} plants` });
            if (entry) {
              runBulk(entry.type, { occurredAt: entry.occurredAt, data: entry.data });
            }
          },
        },
        'More…',
      ),
    );
  }

  refresh();
  return page;
}

/**
 * Due = the schedule says today or earlier. A plant whose interval is
 * unknown is never "due": we don't guess a schedule, so we can't claim one
 * has lapsed. Matches listNeedsWatering's test exactly.
 * @param {object|null|undefined} schedule
 * @returns {boolean}
 */
function isDue(schedule) {
  return Boolean(schedule) && !schedule.neverWatered && schedule.daysUntil <= 0;
}

function filterSelect(label, options, onChange) {
  return el(
    'select',
    {
      className: 'field__control filter-bar__select',
      'aria-label': label,
      onChange: (event) => onChange(event.target.value),
    },
    ...options.map(([value, text]) => el('option', { value }, text)),
  );
}
