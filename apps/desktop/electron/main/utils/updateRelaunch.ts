// "Restart to update" on a Mac: Tipeline quits, and for about half a minute macOS's installer
// (Squirrel's ShipIt) checks and swaps the new app with nothing on screen, then opens it in the
// background (no window in front, only the menu bar icon). So the quitting copy leaves a small
// "Installing" panel up, run by osascript (ShipIt only waits for processes with Tipeline's bundle
// id), and a marker file; the copy ShipIt opens removes the marker, which closes the panel, and
// brings its window to the front.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { shipItStateFile } from './updateInstallGuard';

/** The panel gives up on its own after this, should no Tipeline open again. */
const PANEL_MAX_SECONDS = 120;
/** The panel shows anyway after this, should the quitting copy hang on. */
const PANEL_WAIT_MAX_SECONDS = 20;
/** "Restart to update" to the new version opening took ~22 s; this leaves room for a slow Mac. */
const SHIPIT_RELAUNCH_WINDOW_MS = 3 * 60 * 1000;
/** A marker older than this is left over from an update that never reopened Tipeline. */
const MARKER_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * JXA run by osascript: a floating panel with a spinner that stays while `marker` exists.
 * It appears only once the quitting Tipeline (`waitPid`) is gone, so it doesn't cover the
 * loading screen the window shows until then.
 * Arguments: marker, title, body, max seconds, pid to wait for, max seconds to wait, and the
 * point (screen coordinates, top-left origin as Electron gives them) to center it on, or none to
 * center it on the screen.
 */
export const INSTALLING_PANEL_SCRIPT = `
ObjC.import('Cocoa');
function run(argv) {
  const [marker, title, body, maxSeconds, waitPid, waitSeconds, cx, cy] = argv;
  const fm = $.NSFileManager.defaultManager;
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  app.finishLaunching;
  const w = $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(0, 0, 380, 96),
    $.NSWindowStyleMaskTitled | $.NSWindowStyleMaskFullSizeContentView,
    $.NSBackingStoreBuffered,
    false
  );
  w.titlebarAppearsTransparent = true;
  w.titleVisibility = $.NSWindowTitleHidden;
  w.level = $.NSFloatingWindowLevel;
  w.movableByWindowBackground = true;
  w.hidesOnDeactivate = false;
  const v = w.contentView;
  const spin = $.NSProgressIndicator.alloc.initWithFrame($.NSMakeRect(22, 34, 28, 28));
  spin.style = $.NSProgressIndicatorStyleSpinning;
  spin.startAnimation(null);
  v.addSubview(spin);
  const t = $.NSTextField.labelWithString(title);
  t.font = $.NSFont.boldSystemFontOfSize(13);
  t.frame = $.NSMakeRect(66, 50, 296, 18);
  v.addSubview(t);
  const b = $.NSTextField.wrappingLabelWithString(body);
  b.font = $.NSFont.systemFontOfSize(12);
  b.textColor = $.NSColor.secondaryLabelColor;
  b.frame = $.NSMakeRect(66, 14, 296, 34);
  v.addSubview(b);
  if (cx && cy) {
    const primaryHeight = $.NSScreen.screens.objectAtIndex(0).frame.size.height;
    w.setFrameOrigin($.NSMakePoint(Number(cx) - 190, primaryHeight - Number(cy) - 48));
  } else w.center;
  const tick = () => $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05));
  const quitting = () => {
    const ra = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(waitPid));
    return !ra.isNil() && !ra.terminated;
  };
  const waitEnd = Date.now() + Number(waitSeconds) * 1000;
  while (Date.now() < waitEnd && quitting() && fm.fileExistsAtPath(marker)) tick();
  if (!fm.fileExistsAtPath(marker)) return;
  w.orderFrontRegardless;
  const end = Date.now() + Number(maxSeconds) * 1000;
  while (Date.now() < end && fm.fileExistsAtPath(marker)) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.25));
  }
}
`;

/** What the panel says (the main process has no translations of its own). */
export function installingPanelText(locale: string, version: string): { title: string; body: string } {
  return locale.toLowerCase().startsWith('es')
    ? {
        title: `Instalando Tipeline ${version}`,
        body: 'Tipeline se abrirá de nuevo solo en unos 30 segundos. No hace falta abrirlo.',
      }
    : {
        title: `Installing Tipeline ${version}`,
        body: 'Tipeline opens again by itself in about half a minute. No need to open it.',
      };
}

export interface InstallingPanelOptions {
  markerFile: string;
  version: string;
  locale: string;
  /** The quitting Tipeline: the panel appears once it's gone. Defaults to this process. */
  waitPid?: number;
  /** Where to center the panel: the middle of Tipeline's window. */
  center?: { x: number; y: number };
  now?: number;
  platform?: NodeJS.Platform;
  run?: (args: string[]) => void;
}

/** osascript arguments for the panel. */
export function installingPanelArgs(opts: InstallingPanelOptions): string[] {
  const { title, body } = installingPanelText(opts.locale, opts.version);
  const point = opts.center ? [String(Math.round(opts.center.x)), String(Math.round(opts.center.y))] : [];
  const waitPid = String(opts.waitPid ?? process.pid);
  return [
    '-l',
    'JavaScript',
    '-e',
    INSTALLING_PANEL_SCRIPT,
    opts.markerFile,
    title,
    body,
    String(PANEL_MAX_SECONDS),
    waitPid,
    String(PANEL_WAIT_MAX_SECONDS),
    ...point,
  ];
}

/**
 * Called just before quitting to install: writes the marker and opens the panel, which outlives
 * this process. Mac only; never throws, since the update must go on regardless.
 */
export function showInstallingPanel(opts: InstallingPanelOptions): void {
  if ((opts.platform ?? process.platform) !== 'darwin') return;
  try {
    fs.writeFileSync(opts.markerFile, JSON.stringify({ version: opts.version, at: opts.now ?? Date.now() }));
    const run =
      opts.run ??
      ((args: string[]) => spawn('osascript', args, { detached: true, stdio: 'ignore' }).unref());
    run(installingPanelArgs(opts));
  } catch (err) {
    console.warn('[AppUpdater] installing panel:', (err as Error)?.message ?? err);
  }
}

/**
 * At startup: whether this launch is the reopen after "Restart to update" (a recent marker).
 * Doesn't remove the marker: `endInstallingPanel` does, once the window is up, so the panel
 * stays until there's something to look at.
 */
export function openedAfterUpdate(markerFile: string, now = Date.now()): boolean {
  try {
    const { at } = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
    if (typeof at === 'number' && now - at >= 0 && now - at < MARKER_MAX_AGE_MS) return true;
  } catch {
    // No marker (an ordinary start), or an unreadable one.
  }
  endInstallingPanel(markerFile);
  return false;
}

export interface ShipItRelaunchDeps {
  platform: NodeJS.Platform;
  homeDir: string;
  now: number;
  /** Modification time (ms) of a file, or null when it doesn't exist. */
  modifiedAt: (file: string) => number | null;
  readFile: (file: string) => string;
  exists: (file: string) => boolean;
}

/**
 * Whether macOS's installer has just installed an update and opened this copy: its request was
 * written moments ago and the downloaded app it pointed at is gone (moved into place). Works
 * without the marker, so already on the first update after the release that has this check.
 */
export function installedByShipIt(deps: ShipItRelaunchDeps): boolean {
  if (deps.platform !== 'darwin') return false;
  try {
    const stateFile = shipItStateFile(deps.homeDir);
    const at = deps.modifiedAt(stateFile);
    if (at === null || deps.now - at < 0 || deps.now - at > SHIPIT_RELAUNCH_WINDOW_MS) return false;
    const { updateBundleURL } = JSON.parse(deps.readFile(stateFile));
    if (typeof updateBundleURL !== 'string') return false;
    return !deps.exists(fileURLToPath(updateBundleURL).replace(/\/+$/, ''));
  } catch {
    return false;
  }
}

/** The real checks, for this Mac. */
export function macShipItRelaunchDeps(): ShipItRelaunchDeps {
  return {
    platform: process.platform,
    homeDir: os.homedir(),
    now: Date.now(),
    modifiedAt: (file) => {
      try {
        return fs.statSync(file).mtimeMs;
      } catch {
        return null;
      }
    },
    readFile: (file) => fs.readFileSync(file, 'utf8'),
    exists: (file) => fs.existsSync(file),
  };
}

/** Closes the panel (it watches the marker). */
export function endInstallingPanel(markerFile: string): void {
  try {
    fs.rmSync(markerFile, { force: true });
  } catch {
    // Nothing to close.
  }
}
