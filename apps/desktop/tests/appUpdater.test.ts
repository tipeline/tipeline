import { beforeEach, describe, expect, it, vi } from 'vitest';

const { autoUpdater, stopCoreForUpdate, showInstallingPanel, markQuitting } = vi.hoisted(() => ({
  autoUpdater: {
    on: vi.fn(),
    checkForUpdates: vi.fn(() => Promise.resolve()),
    quitAndInstall: vi.fn(),
    autoDownload: false,
    autoInstallOnAppQuit: true,
  },
  stopCoreForUpdate: vi.fn(),
  showInstallingPanel: vi.fn(),
  markQuitting: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '/user-data', getLocale: () => 'en' },
}));
vi.mock('electron-updater', () => ({ default: { autoUpdater } }));
vi.mock('../electron/main/utils/CoreLauncher', () => ({ stopCoreForUpdate }));
// The installing panel is another process; quitting state is the main process's.
vi.mock('../electron/main/utils/updateRelaunch', () => ({ showInstallingPanel }));
vi.mock('../electron/main/quitState', () => ({ markQuitting }));

async function load() {
  vi.resetModules();
  return import('../electron/main/utils/AppUpdater');
}

function finishDownload(version: string) {
  const [, handler] = autoUpdater.on.mock.calls.find(([event]) => event === 'update-downloaded')!;
  handler({ version });
}

describe('AppUpdater', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  it('does nothing when switched off (dev builds)', async () => {
    const { startAppUpdater, pendingUpdateVersion } = await load();
    await startAppUpdater(() => null, false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(autoUpdater.on).not.toHaveBeenCalled();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(pendingUpdateVersion()).toBeNull();
  });

  it('checks in the background and tells the window when a version is ready', async () => {
    const send = vi.fn();
    const { startAppUpdater, pendingUpdateVersion } = await load();
    await startAppUpdater(() => ({ webContents: { send } }) as any, true);
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
    finishDownload('0.3.0');
    expect(send).toHaveBeenCalledWith('app-update:ready', '0.3.0');
    expect(pendingUpdateVersion()).toBe('0.3.0');
  });

  it('waits for active runs instead of installing over them', async () => {
    stopCoreForUpdate.mockResolvedValue({ ready: false, activeRuns: 2 });
    const { startAppUpdater, installAppUpdate } = await load();
    await startAppUpdater(() => null, true);
    finishDownload('0.3.0');
    expect(await installAppUpdate()).toEqual({ installing: false, activeRuns: 2 });
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(showInstallingPanel).not.toHaveBeenCalled();
  });

  it('installs once Core is out of the way', async () => {
    stopCoreForUpdate.mockResolvedValue({ ready: true });
    const { startAppUpdater, installAppUpdate } = await load();
    await startAppUpdater(() => null, true);
    finishDownload('0.3.0');
    expect(await installAppUpdate()).toEqual({ installing: true });
    // Closing the windows must quit, and the panel says what's going on until the new version opens.
    expect(markQuitting).toHaveBeenCalledOnce();
    expect(showInstallingPanel).toHaveBeenCalledWith({
      markerFile: '/user-data/update-relaunch.json',
      version: '0.3.0',
      locale: 'en',
      center: undefined,
    });
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce();
  });

  describe('for the screen that needs the update', () => {
    const fire = (event: string, payload?: unknown) =>
      autoUpdater.on.mock.calls.find(([name]) => name === event)![1](payload);

    it('checks right away and reports the download', async () => {
      const send = vi.fn();
      const { startAppUpdater, checkForAppUpdate } = await load();
      await startAppUpdater(() => ({ webContents: { send } }) as any, true);
      expect(checkForAppUpdate()).toEqual({ state: 'checking' });
      expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();

      fire('update-available');
      fire('download-progress', { percent: 41.7 });
      expect(send).toHaveBeenLastCalledWith('app-update:status', { state: 'downloading', percent: 41 });
      // Neither another click nor the background check starts it again.
      checkForAppUpdate();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();

      finishDownload('0.3.0');
      expect(checkForAppUpdate()).toEqual({ state: 'ready' });
    });

    it('says when there is no update or the check failed, and can try again', async () => {
      const { startAppUpdater, checkForAppUpdate } = await load();
      await startAppUpdater(() => null, true);
      autoUpdater.checkForUpdates.mockRejectedValueOnce(new Error('offline'));
      checkForAppUpdate();
      await vi.advanceTimersByTimeAsync(0);
      expect(checkForAppUpdate()).toEqual({ state: 'checking' });
      expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
    });

    it('is off in development builds', async () => {
      const { startAppUpdater, checkForAppUpdate } = await load();
      await startAppUpdater(() => null, false);
      expect(checkForAppUpdate()).toEqual({ state: 'off' });
      expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    });
  });
});
