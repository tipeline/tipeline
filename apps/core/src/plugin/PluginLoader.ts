import os from 'os';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { pathToFileURL } from 'url';
import type { ZodTypeAny } from 'zod';
import { buildPluginSchema } from '@tipeline/schemas';
import { PluginService } from '@database/services/PluginService';
import { PluginActionRegistry } from '@/plugin/PluginActionRegistry';
import { PluginParamsRegistry } from '@/plugin/PluginParamsRegistry';
import { PluginDocsRegistry } from '@/plugin/PluginDocsRegistry';
import { PluginRulesRegistry } from '@/plugin/PluginRulesRegistry';
import { PluginSchemaRegistry } from '@/plugin/PluginSchemaRegistry';
import { PluginReturnsRegistry } from '@/plugin/PluginReturnsRegistry';
import { PluginCacheableRegistry } from '@/plugin/PluginCacheableRegistry';
import type { PluginDefinition } from '@/hub/PluginUpdateCheck';
import { PLUGIN_HUBS_DIR, hubPluginPath, isInHubFolder } from '@/plugin/hubPluginPath';

export { PLUGIN_HUBS_DIR };

export const PLUGINS_DIR = path.join(os.homedir(), '.tipeline', 'plugins');
/** Where hub packages are built before they replace an installed plugin. Never scanned. */
export const PLUGIN_STAGING_DIR = '.staging';
// Plugins installed from a hub live in `hubs/<hub id>/<catalog identifier>` (see
// hubPluginPath), so two hubs listing the same identifier never share a folder. Plugins
// added by hand sit directly in PLUGINS_DIR.

/** Every plugin folder: the hand-added ones at the top, then each hub's. */
function pluginFolders(): string[] {
  const subdirs = (dir: string) =>
    fs.existsSync(dir)
      ? fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => e.name)
      : [];

  const folders = subdirs(PLUGINS_DIR)
    .filter((name) => name !== PLUGIN_STAGING_DIR && name !== PLUGIN_HUBS_DIR)
    .map((name) => path.join(PLUGINS_DIR, name));
  const hubsDir = path.join(PLUGINS_DIR, PLUGIN_HUBS_DIR);
  for (const hubId of subdirs(hubsDir)) {
    const hubDir = path.join(hubsDir, hubId);
    folders.push(...subdirs(hubDir).map((name) => path.join(hubDir, name)));
  }
  return folders;
}

export class PluginLoader {
  /**
   * Moves plugins installed from a hub by releases before hub folders (directly in
   * PLUGINS_DIR) into their hub's folder, so the top level holds only plugins added by
   * hand. Run once by Core as it starts, before the first scan; never by a worker, which
   * scans in parallel. A plugin that can't be moved stays where it is and still loads.
   */
  static async moveHubPluginsIntoHubFolders() {
    const linked = (await PluginService.getAll()).filter(
      (p: any) => p.hub_id && p.hub_plugin_identifier && p.path
    );
    for (const plugin of linked) {
      if (isInHubFolder(PLUGINS_DIR, plugin.hub_id, plugin.path)) continue;
      try {
        if (!fs.existsSync(plugin.path)) continue;
        const target = hubPluginPath(PLUGINS_DIR, plugin.hub_id, plugin.hub_plugin_identifier);
        if (fs.existsSync(target)) {
          console.warn(`[PluginLoader] Not moving ${plugin.path}: ${target} is already there`);
          continue;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.renameSync(plugin.path, target);
        await PluginService.movePath(plugin.path, target);
        console.log(`[PluginLoader] Moved hub plugin "${plugin.group}" to ${target}`);
      } catch (err: any) {
        console.warn(`[PluginLoader] Could not move hub plugin "${plugin.group}" from ${plugin.path}: ${err?.message ?? err}`);
      }
    }
  }

  static async load() {
    if (!fs.existsSync(PLUGINS_DIR)) {
      fs.mkdirSync(PLUGINS_DIR, { recursive: true });
      return;
    }

    const active: { path: string; group: string }[] = [];
    for (const pluginPath of pluginFolders()) {
      const group = await this.loadPlugin(pluginPath);
      if (group) active.push({ path: pluginPath, group });
    }

    // Plugins a prior scan registered but this one didn't reconfirm: their
    // folder was deleted, or its exported `group` changed. Flag them
    // `missing` (the row stays, listed, for an explicit remove/restore —
    // see PluginService.markMissingByGroups) and drop their in-memory
    // registrations, since the code backing them is no longer reachable.
    const activeKeys = new Set(active.map((a) => `${a.path}::${a.group}`));
    const known = await PluginService.getAll();
    const newlyMissing = known.filter(
      (p) => p.status !== 'missing' && !activeKeys.has(`${p.path}::${p.group}`)
    );
    for (const plugin of newlyMissing) {
      delete PluginActionRegistry[plugin.group];
      delete PluginParamsRegistry[plugin.group];
      delete PluginDocsRegistry[plugin.group];
      delete PluginRulesRegistry[plugin.group];
      delete PluginSchemaRegistry[plugin.group];
      delete PluginReturnsRegistry[plugin.group];
      delete PluginCacheableRegistry[plugin.group];
    }
    await PluginService.markMissingByGroups(newlyMissing.map((p) => p.group));
  }

  static async reloadSingle(pluginPath: string): Promise<string | null> {
    return await this.loadPlugin(pluginPath);
  }

  /**
   * Reads a package's exports without registering anything — group, version, and what
   * checking saved workflows against it needs. Its code does run.
   */
  static async inspect(pluginPath: string): Promise<PluginDefinition | null> {
    const entryFile = this.resolveEntry(pluginPath);
    if (!entryFile) return null;
    const mod = await this.importEntry(entryFile);
    const definition = mod.default ?? mod;
    if (!definition.group || typeof definition.actions !== 'object' || !definition.actions) return null;
    const asObject = (value: unknown) => (value && typeof value === 'object' ? (value as any) : undefined);
    return {
      group: definition.group,
      version: definition.version,
      actions: definition.actions,
      params: asObject(definition.params),
      rules: asObject(definition.rules),
      returns: asObject(definition.returns),
    };
  }

  /**
   * Imports a plugin's entry file as it is on disk now. Node caches a module by its URL for
   * the life of the process, and an updated plugin keeps its path, so the URL carries a hash
   * of the file: new code is a new module, while unchanged code (every routine rescan) reuses
   * the one already loaded. A plain URL here once handed rescans the code Core started with,
   * which put the old version and actions back after every hub update.
   */
  private static async importEntry(entryFile: string) {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(entryFile)).digest('hex').slice(0, 16);
    return await import(`${pathToFileURL(entryFile).href}?v=${hash}`);
  }

  private static async loadPlugin(pluginPath: string): Promise<string | null> {
    const entryFile = this.resolveEntry(pluginPath);
    if (!entryFile) {
      console.warn(`[PluginLoader] No index.js/index.mjs found in ${pluginPath}, skipping`);
      return null;
    }

    try {
      const mod = await this.importEntry(entryFile);
      const definition = mod.default ?? mod;

      if (!definition.group || typeof definition.actions !== 'object') {
        console.warn(`[PluginLoader] Plugin at ${pluginPath} must export { group, actions }, skipping`);
        return null;
      }

      // Look up any prior record before syncing, so we know both (a) whether
      // this is a brand-new discovery (registered disabled by default) vs. a
      // known plugin whose enabled/disabled state a user already chose, and
      // (b) whether the group is already claimed by a DIFFERENT plugin
      // folder — a plugin-vs-plugin name collision, which must never
      // overwrite that other plugin's registration.
      // A claim by a folder that no longer exists doesn't count: that plugin
      // was deleted, and this folder takes the row over (keeping its on/off
      // state). It keeps the row's hub link only if it's in that hub's own
      // folder; anywhere else it's other code reusing the name, which a hub
      // update must never replace, so it becomes a plugin added by hand.
      const record = await PluginService.getByGroup(definition.group);
      if (record && record.path !== pluginPath && !fs.existsSync(record.path)) {
        const link = await PluginService.getHubLink(record.id);
        if (link && !isInHubFolder(PLUGINS_DIR, link.hub_id, pluginPath)) {
          await PluginService.unlinkHub(record.id);
          console.log(`[PluginLoader] "${definition.group}" at ${pluginPath} replaces a hub plugin, now added by hand`);
        }
      } else if (record && record.path !== pluginPath) {
        console.warn(
          `[PluginLoader] Plugin group "${definition.group}" at ${pluginPath} conflicts with an already-registered plugin at ${record.path}, skipping`
        );
        return null;
      }

      // Sync metadata to DB — this both lists new plugins in the Plugins
      // page (disabled by default) and refreshes metadata for known ones,
      // without touching their existing enabled state.
      await PluginService.registerOrUpdate({
        group: definition.group,
        name: definition.name ?? definition.group,
        description: definition.description,
        author: definition.author,
        version: definition.version,
        path: pluginPath,
        image: this.resolveImage(pluginPath, definition.image),
      });

      if (!record || !record.enabled) {
        console.log(
          record
            ? `[PluginLoader] Plugin "${definition.group}" is disabled, skipping`
            : `[PluginLoader] Discovered new plugin "${definition.group}", registered disabled by default`
        );
        return definition.group;
      }

      // Register actions into the plugin-only registry (kept separate from
      // ActionRegistry, which stays a static, core-only map)
      PluginActionRegistry[definition.group] = definition.actions;

      // Register optional param metadata
      if (definition.params && typeof definition.params === 'object') {
        PluginParamsRegistry[definition.group] = definition.params;
      }

      // Register optional per-action docs (description/example shown in the builder UI)
      if (definition.docs && typeof definition.docs === 'object') {
        PluginDocsRegistry[definition.group] = definition.docs;
      }

      // Register optional cross-field rules (e.g. "require ccEmail when sendCopy is true")
      if (definition.rules && typeof definition.rules === 'object') {
        PluginRulesRegistry[definition.group] = definition.rules;
      }

      // Register optional per-action output types (used to filter/validate the
      // "destination" variable a plugin action's result is written into).
      // An action omitted here (or the whole export omitted) is treated as 'any'.
      if (definition.returns && typeof definition.returns === 'object') {
        PluginReturnsRegistry[definition.group] = definition.returns;
      }

      // Register the actions the plugin says can be cached (see PluginCacheableRegistry).
      if (Array.isArray(definition.cacheable)) {
        PluginCacheableRegistry[definition.group] = {
          version: String(definition.version ?? ''),
          actions: definition.cacheable.filter((name: unknown) => typeof name === 'string'),
        };
      } else {
        delete PluginCacheableRegistry[definition.group];
      }

      // Build and cache a real Zod schema per action, derived from its param
      // defs (+ rules) — this is what ActionFactory enforces at execution
      // time for every invocation path, and what the Desktop builder derives
      // the identical schema from locally (via the same buildPluginSchema
      // function) for live form validation.
      const schemasForGroup: Record<string, ZodTypeAny> = {};
      const paramsByAction = definition.params ?? {};
      const rulesByAction = definition.rules ?? {};
      for (const actionName of Object.keys(definition.actions)) {
        if (!paramsByAction[actionName]) continue;
        schemasForGroup[actionName] = buildPluginSchema(
          paramsByAction[actionName],
          rulesByAction[actionName]
        );
      }
      PluginSchemaRegistry[definition.group] = schemasForGroup;

      console.log(`[PluginLoader] Loaded plugin "${definition.group}" from ${pluginPath}`);
      return definition.group;
    } catch (err) {
      console.error(`[PluginLoader] Failed to load plugin at ${pluginPath}:`, err);
      return null;
    }
  }

  /**
   * A plugin's `image` is either a remote URL, or a path relative to its own
   * folder — resolved here to a path relative to `~/.tipeline` (matching how
   * App/Task images are stored) so the same `tipeline-asset://` protocol
   * handler can serve it.
   */
  private static resolveImage(pluginPath: string, image?: string): string | undefined {
    if (!image) return undefined;
    if (/^https?:\/\//.test(image)) return image;
    const absolute = path.join(pluginPath, image);
    return path.relative(path.dirname(PLUGINS_DIR), absolute);
  }

  private static resolveEntry(pluginPath: string): string | null {
    for (const name of ['index.mjs', 'index.js']) {
      const full = path.join(pluginPath, name);
      if (fs.existsSync(full)) return full;
    }
    return null;
  }
}
