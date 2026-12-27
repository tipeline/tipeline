import { app, type BrowserWindow } from 'electron';
import path from 'node:path';
import type { AppUpdater } from 'electron-updater';
import { stopCoreForUpdate } from './CoreLauncher';
import { markQuitting } from '../quitState';
import { showInstallingPanel } from './updateRelaunch';

// Releases are signed and notarized from 0.1.2 on; macOS refuses to apply an update to an
// unsigned app, so people on an earlier build reinstall by hand once. See RELEASING.md.
const AUTO_UPDATE_ENABLED = true;

const FIRST_CHECK_DELAY_MS = 30_000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** `off`: this copy can't update itself (a development build). `none`: nothing newer is out. */
export interface AppUpdateStatus {
  state: 'off' | 'checking' | 'downloading' | 'ready' | 'none' | 'failed';
  percent?: number;
}

let updater: AppUpdater | null = null;
let status: AppUpdateStatus = { state: 'off' };
let readyVersion: string | null = null;
let windowOf: () => BrowserWindow | null = () => null;

/** Left by the copy that quits to install, removed by the one that opens after it. */
export function updateMarkerFile(): string {
  return path.join(app.getPath('userData'), 'update-relaunch.json');
}

function setStatus(next: AppUpdateStatus): void {
  status = next;
  windowOf()?.webContents.send('app-update:status', next);
}

/** Checks now, unless a check or download is already going or a version is waiting to be installed. */
async function check(): Promise<void> {
  if (!updater || readyVersion || status.state === 'checking' || status.state === 'downloading') return;
  setStatus({ state: 'checking' });
  try {
    await updater.checkForUpdates();
  } catch (err) {
    console.warn('[AppUpdater]', (err as Error)?.message ?? err);
    setStatus({ state: 'failed' });
  }
}

/** For the screen that can't go on without an update: it shouldn't wait for the next check. */
export function checkForAppUpdate(): AppUpdateStatus {
  void check();
  return status;
}

/** Checks GitHub releases and downloads in the background; installing waits for the user. */
export async function startAppUpdater(
  getWindow: () => BrowserWindow | null,
  enabled = AUTO_UPDATE_ENABLED && app.isPackaged
): Promise<void> {
  if (!enabled) return;
  windowOf = getWindow;

  // Loaded only when on, and through default because it's a CommonJS module.
  const { autoUpdater } = (await import('electron-updater')).default;
  updater = autoUpdater;
  autoUpdater.autoDownload = true;
  // Installing replaces the files a running Core uses, so quitting alone must not do it.
  autoUpdater.autoInstallOnAppQuit = false;

  autoUpdater.on('update-available', () => setStatus({ state: 'downloading', percent: 0 }));
  autoUpdater.on('download-progress', ({ percent }) => setStatus({ state: 'downloading', percent: Math.floor(percent) }));
  autoUpdater.on('update-not-available', () => setStatus({ state: 'none' }));
  autoUpdater.on('update-downloaded', ({ version }) => {
    readyVersion = version;
    setStatus({ state: 'ready' });
    getWindow()?.webContents.send('app-update:ready', version);
  });
  // No network or a broken release shouldn't bother anyone: the next check tries again.
  autoUpdater.on('error', (err) => {
    console.warn('[AppUpdater]', err?.message ?? err);
    if (!readyVersion) setStatus({ state: 'failed' });
  });
  status = { state: 'none' };

  setTimeout(check, FIRST_CHECK_DELAY_MS);
  setInterval(check, CHECK_INTERVAL_MS);
}

/** The version waiting to be installed, for a window that opened after it finished downloading. */
export function pendingUpdateVersion(): string | null {
  return readyVersion;
}

export async function installAppUpdate(interrupt = false): Promise<{ installing: boolean; activeRuns?: number }> {
  if (!updater || !readyVersion) return { installing: false };
  const { ready, activeRuns } = await stopCoreForUpdate(interrupt);
  if (!ready) return { installing: false, activeRuns };
  // quitAndInstall closes the windows first: closing must quit, not hide to the tray.
  markQuitting();
  // Nothing of Tipeline may stay open while macOS swaps the app, so this panel (another process)
  // says what's going on until the new version opens.
  const win = windowOf();
  const bounds = win && !win.isDestroyed() && win.isVisible() ? win.getBounds() : null;
  showInstallingPanel({
    markerFile: updateMarkerFile(),
    version: readyVersion,
    locale: app.getLocale(),
    center: bounds ? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 } : undefined,
  });
  updater.quitAndInstall();
  return { installing: true };
}
