// "Restart to update" on a Mac: Tipeline quits and macOS's installer (Squirrel's ShipIt) checks
// the new app's signature (~13 s for Tipeline), swaps it into place and opens it again. Opening
// Tipeline during that check makes ShipIt give up ("1 running instances of the target app"), and
// the old version then offers the same update again. So an older copy opened meanwhile steps aside.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isOlderVersion } from '@tipeline/utils';

/** electron-builder's appId (electron-builder.json5): names ShipIt's cache folder. */
const BUNDLE_ID = 'com.bananacore.tipeline';

export interface InstallGuardDeps {
  platform: NodeJS.Platform;
  currentVersion: string;
  homeDir: string;
  readFile: (file: string) => string;
  /** CFBundleShortVersionString of a .app, or null. */
  bundleVersion: (appPath: string) => string | null;
  /** Whether a ShipIt process for Tipeline is running. */
  shipItRunning: () => boolean;
}

/**
 * The newer version ShipIt is installing right now, when this copy is older than it (it was
 * opened in the middle of the update); null otherwise: no update in progress, ShipIt gave up or
 * finished, or this is the new version ShipIt opened.
 */
export function updateBeingInstalled(deps: InstallGuardDeps): string | null {
  if (deps.platform !== 'darwin') return null;
  try {
    const state = JSON.parse(deps.readFile(shipItStateFile(deps.homeDir)));
    if (typeof state?.updateBundleURL !== 'string') return null;
    const staged = deps.bundleVersion(fileURLToPath(state.updateBundleURL).replace(/\/+$/, ''));
    if (!staged || !isOlderVersion(deps.currentVersion, staged)) return null;
    return deps.shipItRunning() ? staged : null;
  } catch {
    return null;
  }
}

/** ShipIt's request, written when "Restart to update" is clicked and left in place afterwards. */
export function shipItStateFile(homeDir: string): string {
  return path.join(homeDir, 'Library', 'Caches', `${BUNDLE_ID}.ShipIt`, 'ShipItState.plist');
}

/** The real checks, for this Mac. */
export function macInstallGuardDeps(currentVersion: string): InstallGuardDeps {
  return {
    platform: process.platform,
    currentVersion,
    homeDir: os.homedir(),
    readFile: (file) => fs.readFileSync(file, 'utf8'),
    bundleVersion: (appPath) => {
      try {
        const plist = path.join(appPath, 'Contents', 'Info.plist');
        return execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', plist], {
          encoding: 'utf8',
          timeout: 2000,
        }).trim();
      } catch {
        return null;
      }
    },
    shipItRunning: () => {
      try {
        execFileSync('pgrep', ['-f', `${BUNDLE_ID}.ShipIt`], { stdio: 'ignore', timeout: 2000 });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** What the notice says when this copy steps aside (the main process has no translations of its own). */
export function installingNotice(locale: string, version: string): { title: string; body: string } {
  return locale.toLowerCase().startsWith('es')
    ? {
        title: `Instalando Tipeline ${version}`,
        body: 'Tipeline se abrirá solo en unos segundos, cuando termine la actualización.',
      }
    : {
        title: `Installing Tipeline ${version}`,
        body: 'Tipeline opens by itself in a few seconds, once the update is in place.',
      };
}
