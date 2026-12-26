import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  endInstallingPanel,
  installedByShipIt,
  installingPanelArgs,
  openedAfterUpdate,
  showInstallingPanel,
  type ShipItRelaunchDeps,
} from '../electron/main/utils/updateRelaunch';

// After "Restart to update" a Mac showed nothing for ~25 s, then the new version opened behind
// other windows. The quitting copy now leaves an "Installing" panel (osascript) and a marker;
// the copy that opens next removes the marker, closing the panel, and comes to the front.
let dir: string;
let marker: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-relaunch-'));
  marker = path.join(dir, 'update-relaunch.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('showInstallingPanel', () => {
  it('writes the marker and starts the panel on a Mac', () => {
    const runs: string[][] = [];
    showInstallingPanel({
      markerFile: marker,
      version: '0.6.1',
      locale: 'en-US',
      center: { x: 800.4, y: 400.6 },
      waitPid: 4242,
      now: 1000,
      platform: 'darwin',
      run: (args) => runs.push(args),
    });
    expect(JSON.parse(fs.readFileSync(marker, 'utf8'))).toEqual({ version: '0.6.1', at: 1000 });
    expect(runs).toHaveLength(1);
    expect(runs[0].slice(0, 3)).toEqual(['-l', 'JavaScript', '-e']);
    expect(runs[0].slice(4)).toEqual([
      marker,
      'Installing Tipeline 0.6.1',
      'Tipeline opens again by itself in about half a minute. No need to open it.',
      '120',
      '4242',
      '20',
      '800',
      '401',
    ]);
  });

  it('does nothing elsewhere', () => {
    const runs: string[][] = [];
    showInstallingPanel({ markerFile: marker, version: '0.6.1', locale: 'en', platform: 'win32', run: (a) => runs.push(a) });
    expect(runs).toEqual([]);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("doesn't stop the update when the panel can't start", () => {
    expect(() =>
      showInstallingPanel({
        markerFile: marker,
        version: '0.6.1',
        locale: 'en',
        platform: 'darwin',
        run: () => {
          throw new Error('spawn osascript ENOENT');
        },
      })
    ).not.toThrow();
  });
});

describe('installingPanelArgs', () => {
  it('centers on the screen without a window, and speaks Spanish', () => {
    const args = installingPanelArgs({ markerFile: marker, version: '0.6.1', locale: 'es-MX', waitPid: 7 });
    expect(args.slice(4)).toEqual([
      marker,
      'Instalando Tipeline 0.6.1',
      'Tipeline se abrirá de nuevo solo en unos 30 segundos. No hace falta abrirlo.',
      '120',
      '7',
      '20',
    ]);
  });
});

describe('openedAfterUpdate', () => {
  it('is an ordinary start without a marker', () => {
    expect(openedAfterUpdate(marker, 5000)).toBe(false);
  });

  it('is the reopen after an update with a recent marker, which stays for the panel', () => {
    fs.writeFileSync(marker, JSON.stringify({ version: '0.6.1', at: 1000 }));
    expect(openedAfterUpdate(marker, 1000 + 40_000)).toBe(true);
    expect(fs.existsSync(marker)).toBe(true);
    endInstallingPanel(marker);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('ignores and removes a stale or broken marker', () => {
    fs.writeFileSync(marker, JSON.stringify({ version: '0.6.1', at: 1000 }));
    expect(openedAfterUpdate(marker, 1000 + 11 * 60 * 1000)).toBe(false);
    expect(fs.existsSync(marker)).toBe(false);
    fs.writeFileSync(marker, 'not json');
    expect(openedAfterUpdate(marker, 1000)).toBe(false);
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe('installedByShipIt', () => {
  // What ShipIt left after the 0.6.0 install: request written at the click, update folder gone.
  const STATE_FILE = '/Users/me/Library/Caches/com.bananacore.tipeline.ShipIt/ShipItState.plist';
  const STAGED = '/Users/me/Library/Caches/com.bananacore.tipeline.ShipIt/update.Dlx8aIX/Tipeline.app';
  const CLICKED = 1_000_000;
  const shipIt = (overrides: Partial<ShipItRelaunchDeps> = {}): ShipItRelaunchDeps => ({
    platform: 'darwin',
    homeDir: '/Users/me',
    now: CLICKED + 22_000,
    modifiedAt: (file) => (file === STATE_FILE ? CLICKED : null),
    readFile: (file) => {
      if (file !== STATE_FILE) throw new Error('ENOENT');
      return JSON.stringify({ updateBundleURL: `file://${STAGED}/`, targetBundleURL: 'file:///Applications/Tipeline.app/' });
    },
    exists: () => false,
    ...overrides,
  });

  it('is true for the copy ShipIt opens right after installing', () => {
    expect(installedByShipIt(shipIt())).toBe(true);
  });

  it("is false when the update wasn't installed (ShipIt gave up, the download is still there)", () => {
    expect(installedByShipIt(shipIt({ exists: (file) => file === STAGED }))).toBe(false);
  });

  it('is false for a later, ordinary start', () => {
    expect(installedByShipIt(shipIt({ now: CLICKED + 4 * 60 * 1000 }))).toBe(false);
  });

  it('is false without ShipIt files or off a Mac', () => {
    expect(installedByShipIt(shipIt({ modifiedAt: () => null }))).toBe(false);
    expect(installedByShipIt(shipIt({ readFile: () => 'not json' }))).toBe(false);
    expect(installedByShipIt(shipIt({ platform: 'win32' }))).toBe(false);
  });
});
