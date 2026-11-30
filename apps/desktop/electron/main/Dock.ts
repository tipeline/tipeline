import { app, type BrowserWindow } from 'electron';

// The macOS Dock icon shows while any Tipeline window is open — the main window or an
// app/run in its own window — and hides once all of them are closed, while Tipeline keeps
// running in the menu bar. Hiding it whenever the main window closed left an open
// detached window working with no Dock icon. The tray popover isn't tracked.

const windows = new Set<BrowserWindow>();

/** Counts `win` towards the Dock icon from now until it's closed. */
export function trackDockWindow(win: BrowserWindow): void {
  if (process.platform !== 'darwin') return;
  windows.add(win);
  win.on('show', syncDock);
  win.on('hide', syncDock);
  win.on('closed', () => {
    windows.delete(win);
    syncDock();
  });
}

/** Shows the Dock icon right away: call before showing a window so it gets focus. */
export function showDock(): void {
  if (process.platform === 'darwin' && !app.dock?.isVisible()) void app.dock?.show();
}

function syncDock(): void {
  if (process.platform !== 'darwin' || !app.dock) return;
  // A minimized window still counts: its Dock icon is the way back to it.
  const open = [...windows].some((w) => !w.isDestroyed() && (w.isVisible() || w.isMinimized()));
  if (open) showDock();
  else if (app.dock.isVisible()) app.dock.hide();
}
