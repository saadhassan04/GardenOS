/**
 * Needs-attention widget (UI layer, L5) — FR-8.1.
 * Plants whose watering is due per their Karachi care profile (or
 * override), most overdue first, with one-tap watering + Undo.
 */

import { el, svgIcon } from '../utils/dom.js';
import { showToast } from '../components/Toast.js';
import { listNeedsWatering } from '../services/careProfileService.js';
import { logEvent, undoBatch } from '../services/careEventService.js';
import { registerWidget } from './registry.js';

const MAX_ROWS = 4;

registerWidget({
  id: 'needsAttention',
  title: 'Most overdue',
  defaultOrder: 2,
  refreshOn: ['events:logged', 'plant:created', 'plant:updated', 'plant:deleted'],
  async render(container) {
    const due = await listNeedsWatering();
    if (due.length === 0) {
      container.append(
        el('p', { className: 'text-small text-muted' }, 'Nothing is due. The garden approves.'),
      );
    }
    for (const { plant, everyDays, daysSince } of due.slice(0, MAX_ROWS)) {
      container.append(
        el(
          'div',
          { className: 'status-row' },
          el(
            'a',
            { className: 'today-row__body', href: `#/plants/${plant.id}` },
            el('span', {}, plant.name),
            el('span', { className: 'text-small text-muted' }, `Watered ${daysSince}d ago · every ${everyDays}d`),
          ),
          el(
            'button',
            {
              className: 'btn today-act',
              'aria-label': `Log watering for ${plant.name}`,
              onClick: async () => {
                const { batchId } = await logEvent(plant.id, 'watering');
                showToast(`${plant.name} watered`, {
                  actionLabel: 'Undo',
                  onAction: async () => {
                    await undoBatch(batchId);
                    showToast('Undone');
                  },
                });
              },
            },
            svgIcon('drop', { size: 20 }),
          ),
        ),
      );
    }
    container.append(
      el('p', { className: 'widget__more' }, el('a', { className: 'text-small', href: '#/' }, due.length > MAX_ROWS ? `See all ${due.length} on Today →` : 'Open Today →')),
    );
  },
});
