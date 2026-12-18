import { describe, expect, it } from 'vitest';
import { installingNotice, updateBeingInstalled, type InstallGuardDeps } from '../electron/main/utils/updateInstallGuard';

// After "Restart to update", macOS's installer (ShipIt) checks the new app for ~13 s before it
// swaps it in. Opening Tipeline meanwhile made it give up ("1 running instances of the target
// app") and the old version offered the update again. The old version now steps aside; the new
// one ShipIt opens afterwards doesn't.
const STATE = JSON.stringify({
  launchAfterInstallation: true,
  updateBundleURL: 'file:///Users/me/Library/Caches/com.bananacore.tipeline.ShipIt/update.abc/Tipeline.app/',
  bundleIdentifier: 'com.bananacore.tipeline',
  targetBundleURL: 'file:///Applications/Tipeline.app/',
});

function deps(overrides: Partial<InstallGuardDeps> = {}): InstallGuardDeps {
  return {
    platform: 'darwin',
    currentVersion: '0.5.0',
    homeDir: '/Users/me',
    readFile: (file) => {
      if (file === '/Users/me/Library/Caches/com.bananacore.tipeline.ShipIt/ShipItState.plist') return STATE;
      throw new Error('ENOENT');
    },
    bundleVersion: (app) =>
      app === '/Users/me/Library/Caches/com.bananacore.tipeline.ShipIt/update.abc/Tipeline.app' ? '0.5.1' : null,
    shipItRunning: () => true,
    ...overrides,
  };
}

describe('updateBeingInstalled', () => {
  it('names the newer version ShipIt is installing, so this older copy steps aside', () => {
    expect(updateBeingInstalled(deps())).toBe('0.5.1');
  });

  it('lets the new version ShipIt opens start (it is the staged one, or newer)', () => {
    expect(updateBeingInstalled(deps({ currentVersion: '0.5.1' }))).toBeNull();
    expect(updateBeingInstalled(deps({ currentVersion: '0.6.0' }))).toBeNull();
  });

  it('starts normally when ShipIt gave up or finished (a staged update left behind)', () => {
    expect(updateBeingInstalled(deps({ shipItRunning: () => false }))).toBeNull();
  });

  it('starts normally when there is nothing to read, or not on a Mac', () => {
    expect(updateBeingInstalled(deps({ readFile: () => { throw new Error('ENOENT'); } }))).toBeNull();
    expect(updateBeingInstalled(deps({ readFile: () => 'not json' }))).toBeNull();
    expect(updateBeingInstalled(deps({ bundleVersion: () => null }))).toBeNull();
    expect(updateBeingInstalled(deps({ platform: 'win32' }))).toBeNull();
  });
});

describe('installingNotice', () => {
  it('says the app opens by itself, in Spanish or English', () => {
    expect(installingNotice('es-CR', '0.5.1').title).toBe('Instalando Tipeline 0.5.1');
    expect(installingNotice('en-US', '0.5.1').body).toContain('opens by itself');
  });
});

