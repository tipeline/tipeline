import path from 'path';

/**
 * Hub plugins live in `<plugins>/hubs/<hub id>/<catalog identifier>`; everything else
 * directly in `<plugins>` was added by hand. Pure path helpers, given the plugins folder,
 * so PluginLoader and HubSyncService agree on the layout.
 */
export const PLUGIN_HUBS_DIR = 'hubs';

/** Hub ids and catalog identifiers become folder names: anything else (`..`, `/`) is refused. */
export function isPlainFolderName(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name) && name !== '.' && name !== '..';
}

export function hubFolder(pluginsDir: string, hubId: string): string {
  if (!isPlainFolderName(hubId)) throw new Error(`"${hubId}" can't be used as a plugin folder name`);
  return path.join(pluginsDir, PLUGIN_HUBS_DIR, hubId);
}

export function hubPluginPath(pluginsDir: string, hubId: string, identifier: string): string {
  if (!isPlainFolderName(identifier)) throw new Error(`"${identifier}" can't be used as a plugin folder name`);
  return path.join(hubFolder(pluginsDir, hubId), identifier);
}

/** Whether `pluginPath` is one of that hub's plugin folders. */
export function isInHubFolder(pluginsDir: string, hubId: string, pluginPath: string): boolean {
  if (!isPlainFolderName(hubId)) return false;
  return path.dirname(path.resolve(pluginPath)) === path.resolve(hubFolder(pluginsDir, hubId));
}
