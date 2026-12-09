import os from 'os';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { pathToFileURL } from 'url';
import { spawn } from 'child_process';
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
import { HubService } from '@database/services/HubService';
import { HubUpdateEventService } from '@database/services/HubUpdateEventService';
import { LOCAL_NAMESPACE, namespaceOfHub } from '@/plugin/PluginKeys';
import { isPluginKey, pluginKey, plainGroup, splitPluginKey } from '@tipeline/utils';
import { readPluginManifest } from '@/plugin/PluginManifest';
import { PluginHostRegistry, PluginHosts, type PluginHostSpec } from '@/plugin/PluginHosts';

export { PLUGIN_HUBS_DIR };

export const PLUGINS_DIR = path.join(os.homedir(), '.tipeline', 'plugins');
/** Where Remove moves a plugin's folder: out of the scanned folders, kept as a backup. */
export const REMOVED_PLUGINS_DIR = path.join(os.homedir(), '.tipeline', 'removed-plugins');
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

/**
 * The namespace of the plugin in a folder: its hub's for `hubs/<hub id>/…`, `local` for a
 * plugin added by hand. A folder under a hub that's gone keeps that hub's id as namespace,
 * so its key doesn't collide with anything.
 */
async function namespaceOfFolder(pluginPath: string): Promise<string> {
  const hubsDir = path.join(PLUGINS_DIR, PLUGIN_HUBS_DIR);
  const relative = path.relative(hubsDir, pluginPath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return LOCAL_NAMESPACE;
  const hubId = relative.split(path.sep)[0];
  const hub = await HubService.getById(hubId);
  return hub ? namespaceOfHub(hub) : hubId.toLowerCase().replace(/[^a-z0-9]/g, '') || LOCAL_NAMESPACE;
}

/** Where what plugins export is cached (outside the plugins folder: never scanned, never theirs). */
export const PLUGIN_CACHE_DIR = path.join(os.homedir(), '.tipeline', 'plugin-cache');
const exportsCache = new Map<string, any>();

/** A hash of a plugin folder's files (not node_modules): changes whenever its code does. */
function folderFingerprint(folder: string): string {
  const hash = crypto.createHash('sha256').update(fs.realpathSync(folder));
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) hash.update(entry.name).update(fs.readFileSync(full));
    }
  };
  walk(folder);
  return hash.digest('hex').slice(0, 32);
}

/** The params each action marks as files (`file: "read" | "write"`), for its host's grants. */
function fileParamsOf(params: unknown): PluginHostSpec['fileParams'] {
  const out: PluginHostSpec['fileParams'] = {};
  if (!params || typeof params !== 'object') return out;
  for (const [action, defs] of Object.entries(params as Record<string, any[]>)) {
    if (!Array.isArray(defs)) continue;
    const marked = defs
      .filter((d) => d && (d.file === 'read' || d.file === 'write') && typeof d.name === 'string')
      .map((d) => ({ name: d.name, mode: d.file as 'read' | 'write' }));
    if (marked.length) out[action] = marked;
  }
  return out;
}

/**
 * The placeholder group of a plugin found without a manifest: its code hasn't run, so its real
 * group isn't known yet. `~` never appears in a real group, so no workflow step can name it.
 */
function unreadGroup(pluginPath: string): string {
  return `~${path.basename(pluginPath).toLowerCase().replace(/[^a-z0-9-]/g, '')}`;
}
const isUnreadKey = (key: string) => plainGroup(key).startsWith('~');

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
    for (const plugin of newlyMissing) this.unregister(plugin.group);
    await PluginService.markMissingByGroups(newlyMissing.map((p) => p.group));
  }

  /** Drops a plugin's actions, params, docs, rules, schemas and returns from memory. */
  static unregister(key: string) {
    PluginHosts.stop(key);
    delete PluginHostRegistry[key];
    delete PluginActionRegistry[key];
    delete PluginParamsRegistry[key];
    delete PluginDocsRegistry[key];
    delete PluginRulesRegistry[key];
    delete PluginSchemaRegistry[key];
    delete PluginReturnsRegistry[key];
    delete PluginCacheableRegistry[key];
  }

  /**
   * Uninstalls a plugin: unloads it, moves its folder out of the plugins folder (to
   * REMOVED_PLUGINS_DIR, as a backup) and deletes its row and hub link, so the next scan
   * doesn't find it again. A folder outside the plugins folder is never touched.
   * Returns where the folder went, if it was moved.
   */
  static async uninstall(identifier: string): Promise<{ movedTo: string | null }> {
    const plugin = await PluginService.getByIdentifier(identifier);
    if (!plugin) throw new Error(`Plugin "${identifier}" not found`);
    this.unregister(plugin.group);
    let movedTo: string | null = null;
    const inside = path.relative(PLUGINS_DIR, plugin.path ?? '');
    if (plugin.path && fs.existsSync(plugin.path) && inside && !inside.startsWith('..') && !path.isAbsolute(inside)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      movedTo = path.join(REMOVED_PLUGINS_DIR, `${stamp}-${String(plugin.group).replace('/', '-')}`);
      fs.mkdirSync(REMOVED_PLUGINS_DIR, { recursive: true });
      fs.renameSync(plugin.path, movedTo);
    }
    await PluginService.unlinkHub(plugin.id);
    await PluginService.remove(identifier);
    // Its update history and anything waiting for review go with it.
    await HubUpdateEventService.forget('plugin', identifier);
    return { movedTo };
  }

  /** `known.group`: the plugin's group when the caller learned it another way (a hub install). */
  static async reloadSingle(pluginPath: string, known: { group?: string } = {}): Promise<string | null> {
    return await this.loadPlugin(pluginPath, known);
  }

  /**
   * Reads a package's exports (group, version, actions, params, rules, returns) without
   * registering anything, for checking an update against saved workflows. Its code runs, but
   * never in Core: in a separate Node process under Node's permission model, allowed to read
   * only the package's own folder, with no file writes, no programs, no workers and an empty
   * environment. (Node 24 can't block its network; see plugin-permissions.md.)
   */
  static async inspect(pluginPath: string): Promise<PluginDefinition | null> {
    // Node's permission checks compare real paths (on macOS /var is a link to /private/var).
    const folder = fs.realpathSync(pluginPath);
    const entryFile = this.resolveEntry(folder);
    if (!entryFile) return null;
    const script = `
      const mod = await import(${JSON.stringify(pathToFileURL(entryFile).href)});
      const d = mod.default ?? mod;
      const plain = (v) => (v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : undefined);
      const text = (v) => (typeof v === 'string' ? v : undefined);
      const ok = d && d.group && d.actions && typeof d.actions === 'object';
      process.stdout.write(JSON.stringify(ok ? {
        group: d.group, version: text(d.version), name: text(d.name), description: text(d.description),
        author: text(d.author), image: text(d.image),
        actions: Object.fromEntries(Object.keys(d.actions).map((name) => [name, true])),
        params: plain(d.params), rules: plain(d.rules), returns: plain(d.returns), docs: plain(d.docs),
        cacheable: Array.isArray(d.cacheable) ? d.cacheable.filter((n) => typeof n === 'string') : undefined,
      } : null));`;
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--permission', `--allow-fs-read=${folder}`, '--input-type=module', '--eval', script],
        {
          cwd: folder,
          // Desktop runs Core on Electron's Node: the same binary, in Node mode.
          env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {},
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 20_000,
        }
      );
      let out = '';
      let err = '';
      child.stdout.on('data', (chunk) => (out += chunk));
      child.stderr.on('data', (chunk) => (err += chunk));
      child.on('error', reject);
      child.on('close', (code) =>
        code === 0 ? resolve(out) : reject(new Error(`Couldn't read the plugin at ${pluginPath}: ${err.trim().split('\n').pop() || `exit ${code}`}`))
      );
    });
    return output.trim() ? (JSON.parse(output) as PluginDefinition | null) : null;
  }

  /**
   * A plugin's exports as `inspect` reads them, cached per version of its files (a hash of
   * everything in its folder but node_modules), in memory and in PLUGIN_CACHE_DIR, so Core's
   * start and every run thread don't each start a process per plugin.
   */
  static async readExports(pluginPath: string): Promise<any | null> {
    const fingerprint = folderFingerprint(pluginPath);
    const cached = exportsCache.get(fingerprint);
    if (cached) return cached;
    const cacheFile = path.join(PLUGIN_CACHE_DIR, `${fingerprint}.json`);
    try {
      const fromDisk = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      exportsCache.set(fingerprint, fromDisk);
      return fromDisk;
    } catch {
      // Not read yet.
    }
    const definition = await this.inspect(pluginPath);
    if (!definition) return null;
    exportsCache.set(fingerprint, definition);
    try {
      fs.mkdirSync(PLUGIN_CACHE_DIR, { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify(definition));
    } catch {
      // Read again next time.
    }
    return definition;
  }

  /** Loads the plugin in a folder; returns its key (`<namespace>/<group>`), or null. */
  private static async loadPlugin(pluginPath: string, known: { group?: string } = {}): Promise<string | null> {
    const entryFile = this.resolveEntry(pluginPath);
    if (!entryFile) {
      console.warn(`[PluginLoader] No index.js/index.mjs found in ${pluginPath}, skipping`);
      return null;
    }

    try {
      // What the plugin is, without running its code: its manifest (package.json), else what
      // an earlier load of this folder found. A plugin that's off is listed from that alone;
      // its code is imported only once it's turned on (apps/docs/internals/plugin-permissions.md).
      const manifest = readPluginManifest(pluginPath);
      const atPath = await PluginService.getByPath(pluginPath);
      const namespace =
        atPath && isPluginKey(atPath.group) ? splitPluginKey(atPath.group).namespace! : await namespaceOfFolder(pluginPath);
      const knownGroup =
        manifest?.group ??
        known.group ??
        (atPath && isPluginKey(atPath.group) && !isUnreadKey(atPath.group) ? plainGroup(atPath.group) : undefined);
      let key = knownGroup
        ? atPath && atPath.group === pluginKey(namespace, knownGroup)
          ? atPath.group
          : pluginKey(namespace, knownGroup)
        : (atPath?.group ?? pluginKey(namespace, unreadGroup(pluginPath)));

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
      let record = await PluginService.getByGroup(key);
      if (!(await this.claimKey(key, record, pluginPath))) return null;

      if (!record || !record.enabled) {
        await PluginService.registerOrUpdate({
          group: key,
          name: manifest?.name ?? record?.name ?? knownGroup ?? path.basename(pluginPath),
          description: manifest?.description ?? record?.description,
          author: manifest?.author ?? record?.author,
          version: manifest?.version ?? record?.version,
          path: pluginPath,
          image: this.resolveImage(pluginPath, manifest?.image) ?? record?.image ?? this.defaultImage(pluginPath),
        });
        console.log(
          record
            ? `[PluginLoader] Plugin "${key}" is turned off: listed, its code not loaded`
            : knownGroup
              ? `[PluginLoader] Discovered new plugin "${key}", registered disabled by default; its code isn't loaded until it's turned on`
              : `[PluginLoader] Found a plugin at ${pluginPath} without a manifest; it's read once it's turned on`
        );
        return key;
      }

      // Turned on. Its code still never runs in Core: what Core needs to know (actions,
      // params, docs…) is read in a restricted process (cached per version of its files), and
      // its actions run in its own plugin host (PluginHosts).
      if (manifest?.permissionsError) {
        console.warn(`[PluginLoader] ${pluginPath}: its declared permissions can't be read (${manifest.permissionsError}), skipping`);
        return null;
      }
      const definition: any = await this.readExports(pluginPath);
      if (!definition) {
        console.warn(`[PluginLoader] Plugin at ${pluginPath} must export { group, actions }, skipping`);
        return null;
      }

      if (!definition.group || typeof definition.actions !== 'object') {
        console.warn(`[PluginLoader] Plugin at ${pluginPath} must export { group, actions }, skipping`);
        return null;
      }
      if (String(definition.group).includes('/')) {
        console.warn(`[PluginLoader] Plugin at ${pluginPath} exports group "${definition.group}"; a group can't contain "/", skipping`);
        return null;
      }
      // The code is what counts: a plugin read for the first time, or whose manifest said
      // another group, takes the key of the group it exports.
      const exportedKey = pluginKey(namespace, definition.group);
      if (exportedKey !== key) {
        if (manifest?.group && manifest.group !== definition.group) {
          console.warn(`[PluginLoader] ${pluginPath}: package.json says group "${manifest.group}", the code exports "${definition.group}"`);
        }
        const owner = await PluginService.getByGroup(exportedKey);
        if (!(await this.claimKey(exportedKey, owner, pluginPath))) return null;
        if (owner && owner.id !== record.id) {
          console.warn(`[PluginLoader] "${exportedKey}" is already listed for ${owner.path}, skipping ${pluginPath}`);
          return null;
        }
        await PluginService.setGroup(record.id, exportedKey);
        key = exportedKey;
        record = (await PluginService.getByGroup(key))!;
      }

      // Sync metadata to DB, keeping its on/off state.
      await PluginService.registerOrUpdate({
        group: key,
        name: definition.name ?? manifest?.name ?? definition.group,
        description: definition.description ?? manifest?.description,
        author: definition.author ?? manifest?.author,
        version: definition.version ?? manifest?.version,
        path: pluginPath,
        image: this.resolveImage(pluginPath, definition.image ?? manifest?.image),
      });

      // Each action is a stand-in that runs it in the plugin's host. A new version stops the
      // hosts of the old one.
      PluginHosts.stop(key);
      const folder = fs.realpathSync(pluginPath);
      PluginHostRegistry[key] = {
        key,
        folder,
        entry: path.join(folder, path.basename(entryFile)),
        permissions: manifest?.permissions ?? null,
        fileParams: fileParamsOf(definition.params),
      };
      const hostKey = key;
      PluginActionRegistry[key] = Object.fromEntries(
        Object.keys(definition.actions).map((name) => [
          name,
          (params: any, task: any) => PluginHosts.call(hostKey, name, params, task),
        ])
      );

      // Register optional param metadata
      if (definition.params && typeof definition.params === 'object') {
        PluginParamsRegistry[key] = definition.params;
      }

      // Register optional per-action docs (description/example shown in the builder UI)
      if (definition.docs && typeof definition.docs === 'object') {
        PluginDocsRegistry[key] = definition.docs;
      }

      // Register optional cross-field rules (e.g. "require ccEmail when sendCopy is true")
      if (definition.rules && typeof definition.rules === 'object') {
        PluginRulesRegistry[key] = definition.rules;
      }

      // Register optional per-action output types (used to filter/validate the
      // "destination" variable a plugin action's result is written into).
      // An action omitted here (or the whole export omitted) is treated as 'any'.
      if (definition.returns && typeof definition.returns === 'object') {
        PluginReturnsRegistry[key] = definition.returns;
      }

      // Register the actions the plugin says can be cached (see PluginCacheableRegistry).
      if (Array.isArray(definition.cacheable)) {
        PluginCacheableRegistry[key] = {
          version: String(definition.version ?? ''),
          actions: definition.cacheable.filter((name: unknown) => typeof name === 'string'),
        };
      } else {
        delete PluginCacheableRegistry[key];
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
      PluginSchemaRegistry[key] = schemasForGroup;

      console.log(`[PluginLoader] Loaded plugin "${key}" from ${pluginPath}`);
      return key;
    } catch (err) {
      console.error(`[PluginLoader] Failed to load plugin at ${pluginPath}:`, err);
      return null;
    }
  }

  /**
   * Whether this folder may use `key`. Another folder that's gone gives it up (this folder
   * takes the row over; it keeps that row's hub link only if it's in the hub's own folder,
   * otherwise it becomes a plugin added by hand). Another folder that's still there keeps it.
   */
  private static async claimKey(key: string, record: any, pluginPath: string): Promise<boolean> {
    if (!record || record.path === pluginPath) return true;
    if (!fs.existsSync(record.path)) {
      const link = await PluginService.getHubLink(record.id);
      if (link && !isInHubFolder(PLUGINS_DIR, link.hub_id, pluginPath)) {
        await PluginService.unlinkHub(record.id);
        console.log(`[PluginLoader] "${key}" at ${pluginPath} replaces a hub plugin, now added by hand`);
      }
      return true;
    }
    console.warn(`[PluginLoader] Plugin group "${key}" at ${pluginPath} conflicts with an already-registered plugin at ${record.path}, skipping`);
    return false;
  }

  /** `image.png` in the plugin's folder, the catalog convention, when nothing else names an image. */
  private static defaultImage(pluginPath: string): string | undefined {
    return fs.existsSync(path.join(pluginPath, 'image.png')) ? this.resolveImage(pluginPath, 'image.png') : undefined;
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
