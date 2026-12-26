/**
 * File download / file picking helpers (UI layer, L5).
 * The single place the app hands files to, or receives files from, the
 * user's device. Services stay DOM-free and deal only in Blobs.
 */

import { el } from '../utils/dom.js';

/**
 * Trigger a browser download of a Blob.
 * @param {Blob} blob
 * @param {string} filename
 */
export function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = el('a', { href: url, download: filename });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  // Late revocation: some browsers start the download asynchronously.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Chromium refuses to share more than 50 MB, whatever app you pick. */
const CHROMIUM_SHARE_LIMIT = 50 * 1024 * 1024;

/**
 * The file as this phone's share sheet accepts it, or null when it can't be
 * shared. Chromium has no .json on its share list, so there it goes as .txt.
 */
function shareable(blob, filename) {
  if (!window.matchMedia('(pointer: coarse)').matches || (navigator.userAgentData && blob.size > CHROMIUM_SHARE_LIMIT)) {
    return null;
  }
  const files = [
    new File([blob], filename, { type: 'application/json' }),
    new File([blob], `${filename}.txt`, { type: 'text/plain' }),
  ];
  return (navigator.userAgentData ? files.reverse() : files).find((file) => navigator.canShare?.({ files: [file] })) ?? null;
}

/** @returns {boolean} whether to offer sharing for this file on this device */
export const canShareFile = (blob, filename) => shareable(blob, filename) !== null;

/**
 * Open the phone's share sheet. Call it straight from a tap.
 * @returns {Promise<'shared'|'cancelled'|'failed'>}
 */
export async function shareFile(blob, filename) {
  try {
    await navigator.share({ files: [shareable(blob, filename)], title: filename });
    return 'shared';
  } catch (error) {
    return error.name === 'AbortError' ? 'cancelled' : 'failed';
  }
}

/**
 * Ask the user to pick a single file.
 * @param {string} accept input accept attribute, e.g. ".json,application/json"
 * @param {{capture?: 'environment'|'user'}} [options] mobile browsers open
 *   the camera directly when capture is set (photo logging in the garden)
 * @returns {Promise<File|null>} null when the picker is dismissed
 */
export function pickFile(accept, options = {}) {
  return new Promise((resolve) => {
    const input = el('input', {
      type: 'file',
      accept,
      capture: options.capture ?? null,
      className: 'visually-hidden',
    });
    const finish = (file) => {
      input.remove();
      resolve(file);
    };
    input.addEventListener('change', () => finish(input.files?.[0] ?? null));
    // "cancel" fires in current browsers; older ones simply leak one hidden
    // input until the next pick — harmless.
    input.addEventListener('cancel', () => finish(null));
    document.body.append(input);
    input.click();
  });
}
