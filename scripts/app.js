/**
 * GardenOS application bootstrap — ARCHITECTURE.md §5.4 startup sequence.
 * Order matters: error capture → service worker → theme → routing → nav.
 * Step 3 (IndexedDB open + migrations) joins this sequence in the next
 * v1.0 increment (T-017); persistent storage is requested from Settings
 * and automatically once data exists.
 */

import { logger, installGlobalErrorCapture } from '../utils/logger.js';
import { bus } from '../hooks/bus.js';
import { registerRoute, setNotFound, startRouter } from '../hooks/router.js';
import { getSetting } from '../storage/settings.js';
import { openDatabase } from '../database/db.js';
import {
  ensureSeededGarden,
  ensureGardenRecategorized,
  ensurePhotoAuditCorrected,
} from '../services/gardenSeedService.js';
import { getStorageStatus, requestPersistentStorage } from '../services/storageStatusService.js';
import { mountNavigation } from '../components/Navigation.js';
import { showToast } from '../components/Toast.js';
import '../widgets/index.js'; // widgets self-register before the dashboard renders
import { renderTodayPage } from '../pages/TodayPage.js';
import { renderDashboardPage } from '../pages/DashboardPage.js';
import { renderPlantsPage } from '../pages/PlantsPage.js';
import { renderPlantFormPage } from '../pages/PlantFormPage.js';
import { renderPlantDetailPage } from '../pages/PlantDetailPage.js';
import { renderNotesPage } from '../pages/NotesPage.js';
import { renderLocationsPage } from '../pages/LocationsPage.js';
import { renderCareProfilesPage } from '../pages/CareProfilesPage.js';
import { renderCareProfileFormPage } from '../pages/CareProfileFormPage.js';
import { renderGalleryPage } from '../pages/GalleryPage.js';
import { renderKitchenGardenPage } from '../pages/KitchenGardenPage.js';
import { renderTasksPage } from '../pages/TasksPage.js';
import { renderRecordsPage } from '../pages/RecordsPage.js';
import { renderMorePage } from '../pages/MorePage.js';
import { announceDueTasks } from '../services/notificationService.js';
import { ensureSeededCareProfiles } from '../services/careProfileService.js';
import { renderNoteFormPage } from '../pages/NoteFormPage.js';
import { renderSettingsPage } from '../pages/SettingsPage.js';
import { renderDiagnosticsPage } from '../pages/DiagnosticsPage.js';
import { renderNotFoundPage } from '../pages/NotFoundPage.js';
import { APP_VERSION } from '../config/constants.js';

/**
 * Apply a theme choice at runtime (Settings changes). The pre-paint pass is
 * scripts/theme-init.js; this mirrors its resolution logic for live updates.
 * @param {'dark'|'light'|'auto'} theme
 */
function applyTheme(theme) {
  const prefersLight = window.matchMedia('(prefers-color-scheme: light)').matches;
  const resolved = theme === 'auto' ? (prefersLight ? 'light' : 'dark') : theme;
  document.documentElement.setAttribute('data-theme', resolved);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', resolved === 'light' ? '#F6F8F4' : '#0F1511');
}

/**
 * Register the service worker and keep the app on the newest version without
 * the owner having to notice a prompt: a waiting update is applied as soon as
 * nothing is being typed or shown in a dialog (the page reloads itself; garden
 * data lives in IndexedDB and is untouched). If the owner is mid-edit, the
 * "Update" bar stays as a fallback and the switch happens on the next check.
 */
async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    logger.warn('Service workers unsupported; offline mode unavailable');
    return;
  }
  try {
    // updateViaCache 'none': static hosts cache files for minutes; never let that hide a new version.
    const registration = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });

    const idle = () => !document.querySelector('dialog[open]')
      && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
    const applyIfReady = () => {
      const waiting = registration.waiting;
      if (!waiting || !navigator.serviceWorker.controller) {
        return;
      }
      if (idle()) {
        waiting.postMessage({ type: 'SKIP_WAITING' });
      } else if (!document.querySelector('.toast--update')) {
        showToast('A new version of GardenOS is ready', {
          sticky: true,
          actionLabel: 'Update',
          onAction: () => waiting.postMessage({ type: 'SKIP_WAITING' }),
          className: 'toast--update',
        });
      }
    };

    // An update that finished installing while the app was closed is already
    // "waiting" at launch and fires no event — pick it up here.
    applyIfReady();

    const check = () => registration.update().then(applyIfReady, () => {});
    // An installed app is rarely "navigated": look again whenever it returns to the foreground, and hourly while open.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        check();
      }
    });
    window.setInterval(check, 60 * 60 * 1000);
    bus.on('route:changed', applyIfReady); // a pending update lands as soon as the owner navigates

    registration.addEventListener('updatefound', () => {
      const incoming = registration.installing;
      incoming?.addEventListener('statechange', () => {
        if (incoming.state === 'installed') {
          applyIfReady();
        }
      });
    });

    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!reloading) {
        reloading = true;
        window.location.reload();
      }
    });
  } catch (error) {
    logger.error('Service worker registration failed', { error: error.message });
  }
}

function registerRoutes() {
  registerRoute('/', 'Today', renderTodayPage);
  registerRoute('/dashboard', 'Dashboard', renderDashboardPage);
  registerRoute('/plants', 'Plants', renderPlantsPage);
  registerRoute('/plants/new', 'Add plant', renderPlantFormPage);
  registerRoute('/plants/:id', 'Plant', renderPlantDetailPage);
  registerRoute('/plants/:id/edit', 'Edit plant', renderPlantFormPage);
  registerRoute('/notes', 'Notes', renderNotesPage);
  registerRoute('/notes/new', 'Add note', renderNoteFormPage);
  registerRoute('/notes/:id/edit', 'Edit note', renderNoteFormPage);
  registerRoute('/locations', 'Locations', renderLocationsPage);
  registerRoute('/care-profiles', 'Care profiles', renderCareProfilesPage);
  registerRoute('/care-profiles/new', 'New care profile', renderCareProfileFormPage);
  registerRoute('/care-profiles/:id/edit', 'Edit care profile', renderCareProfileFormPage);
  registerRoute('/gallery', 'Gallery', renderGalleryPage);
  registerRoute('/kitchen', 'Kitchen garden', renderKitchenGardenPage);
  registerRoute('/tasks', 'Tasks', renderTasksPage);
  registerRoute('/records', 'Records', renderRecordsPage);
  registerRoute('/more', 'More', renderMorePage);
  registerRoute('/settings', 'Settings', renderSettingsPage);
  registerRoute('/diagnostics', 'Diagnostics', renderDiagnosticsPage);
  setNotFound(renderNotFoundPage);
}

async function bootstrap() {
  installGlobalErrorCapture();
  logger.info(`GardenOS v${APP_VERSION} starting`);

  registerServiceWorker();

  // Step 3 of the startup sequence (ARCHITECTURE.md §5.4): open the database
  // and run pending migrations before any screen renders. If this fails the
  // shell still loads — Settings and Diagnostics must stay reachable so the
  // user can inspect the failure and (soon) restore a backup.
  try {
    await openDatabase();
    // First-run seeding: Karachi care presets (T-039), then the owner's
    // documented starter garden. User data is never overwritten.
    await ensureSeededCareProfiles();
    await ensureSeededGarden();
    await ensureGardenRecategorized();
    await ensurePhotoAuditCorrected();
    protectStorage();
  } catch (error) {
    logger.error('Database unavailable', { error: error.message });
    showToast('Garden database could not be opened — see Diagnostics', {
      sticky: true,
      actionLabel: 'Open',
      onAction: () => {
        window.location.hash = '#/diagnostics';
      },
    });
  }

  applyTheme(getSetting('theme'));
  bus.on('settings:changed', ({ key, value }) => {
    if (key === 'theme') {
      applyTheme(value);
    }
  });

  registerRoutes();

  // Five slots on a phone (UI_GUIDELINES.md §5); the sidebar has room for
  // the `wide` ones too. Everything else lives under More.
  mountNavigation(document.getElementById('app-nav'), [
    { label: 'Today', path: '/', icon: 'home' },
    { label: 'Dashboard', path: '/dashboard', icon: 'grid', wide: true },
    { label: 'Plants', path: '/plants', icon: 'leaf' },
    { label: 'Tasks', path: '/tasks', icon: 'calendar' },
    { label: 'Kitchen', path: '/kitchen', icon: 'basket' },
    { label: 'Records', path: '/records', icon: 'note', wide: true },
    { label: 'More', path: '/more', icon: 'dots' },
  ]);

  if (!window.location.hash) {
    window.location.hash = '#/';
  }
  startRouter(document.getElementById('app-main'));

  announceDueTasks(); // badge + (permitted) notification for due tasks
  logger.info('GardenOS ready');
}

/**
 * Ask the browser to protect our storage from eviction as soon as data
 * exists (NFR-3.2). Fire-and-forget: browsers grant silently, prompt, or
 * decline by heuristic — Settings → Storage shows the outcome and keeps
 * the manual button for retries.
 */
async function protectStorage() {
  try {
    const status = await getStorageStatus();
    if (status.persisted === false) {
      await requestPersistentStorage();
    }
  } catch (error) {
    logger.warn('Storage protection request failed', { error: error.message });
  }
}

bootstrap();
