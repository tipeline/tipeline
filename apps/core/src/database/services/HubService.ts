import fs from 'node:fs';
import path from 'node:path';
import {
  generateIdentifier,
  LOCAL_NAMESPACE,
  NAMESPACE_FORMAT,
  OFFICIAL_NAMESPACE,
  RESERVED_NAMESPACES,
  namespaceFromName,
} from '@tipeline/utils';
import { parsePublicKey } from '@tipeline/utils/hubSigning';
import { expandHomePath } from '@utils/expandHome';
import { Hub } from '@database/models/Hub';
import { TaskHubLink } from '@database/models/TaskHubLink';
import { AppHubLink } from '@database/models/AppHubLink';
import { PluginHubLink } from '@database/models/PluginHubLink';
import { Plugin } from '@database/models/Plugin';
import { OFFICIAL_HUB } from '@/hub/officialHub';

export { OFFICIAL_HUB };

/** A local folder may be typed as "~/…"; it is saved as the full path so every reader sees the same folder. */
function normalizeHubTarget(type: string, target: string): string {
  const trimmed = (target ?? '').trim();
  return type === 'local_folder' ? expandHomePath(trimmed) : trimmed;
}

/** A wrong hub otherwise only shows up later, as an hourly line in a log. */
function assertValidHubTarget(type: string, target: string) {
  if (type === 'local_folder') {
    if (!path.isAbsolute(target ?? '')) throw new Error(`A local_folder hub needs an absolute folder path, not "${target}".`);
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw new Error(`Folder not found: ${target}`);
    // A folder hub is read from its hub.json: refuse a folder without one now, rather than
    // every time its list is opened (a common slip: the folder that holds several hubs).
    if (!fs.existsSync(path.join(target, 'hub.json'))) {
      throw new Error(`No hub.json in ${target}. Pick the hub's own folder, the one that has its hub.json.`);
    }
  } else if (type === 'remote') {
    let protocol = '';
    try {
      protocol = new URL(target).protocol;
    } catch {
      // reported below
    }
    if (protocol !== 'http:' && protocol !== 'https:') {
      throw new Error(`A remote hub needs an http:// or https:// address, not "${target}".`);
    }
  } else {
    throw new Error(`Unknown hub type "${type}". Use remote or local_folder.`);
  }
}

/** A token is only sent to a remote hub's own host: on a folder it would do nothing. */
function assertTokenFits(type: string, token: string | null | undefined) {
  if (type === 'local_folder' && token?.trim()) {
    throw new Error('A local_folder hub is read from disk, so it takes no token. Tokens are for remote hubs.');
  }
}

export function isBuiltInHub(id: string): boolean {
  return id === OFFICIAL_HUB.id;
}

/**
 * The public keys a hub's items must be signed with, as people paste them (one per entry,
 * or several in one string on separate lines or separated by commas). Duplicates go.
 * Empty: the hub doesn't sign.
 */
export function normalizeSigningKeys(input: string | string[] | null | undefined): string[] | null {
  const entries = (Array.isArray(input) ? input : [input ?? ''])
    .flatMap((entry) => String(entry ?? '').split(/[\s,]+/))
    .map((entry) => entry.trim())
    .filter(Boolean);
  const keys = [...new Set(entries.map((entry) => parsePublicKey(entry)))];
  return keys.length ? keys : null;
}

/**
 * Throws unless `namespace` can be this hub's: well formed, not reserved (`tipeline` is
 * Tipeline Hub's, `local` is for plugins added by hand), not another hub's, and not held by
 * plugins from a hub that was removed (so a new hub can't take over their name).
 */
async function assertNamespaceFree(namespace: string, hubId: string | null) {
  if (!NAMESPACE_FORMAT.test(namespace)) {
    throw new Error(`Namespace "${namespace}" isn't valid: use 2 to 32 lowercase letters and digits, like "acme".`);
  }
  if (RESERVED_NAMESPACES.includes(namespace)) {
    throw new Error(
      namespace === OFFICIAL_NAMESPACE
        ? `The namespace "${OFFICIAL_NAMESPACE}" belongs to ${OFFICIAL_HUB.name}; another hub can't use it.`
        : `The namespace "${LOCAL_NAMESPACE}" is for plugins added by hand; a hub can't use it.`
    );
  }
  const other = await Hub.query().where({ namespace }).whereNot({ id: hubId ?? '' }).first();
  if (other) throw new Error(`The namespace "${namespace}" is already used by hub "${other.name}". Choose another one.`);
  const orphans = await Plugin.query()
    .where('group', 'like', `${namespace}/%`)
    .whereNotExists(PluginHubLink.query().whereColumn('plugin_hub_link.plugin_id', 'plugin.id').where('hub_id', hubId ?? ''));
  if (orphans.length) {
    throw new Error(
      `The namespace "${namespace}" is used by installed plugins (${orphans.map((p) => p.name).join(', ')}) ` +
        `that didn't come from this hub. Choose another namespace, or remove those plugins first.`
    );
  }
}

/** The namespace for a new hub: the one it declares, else one made from its name that isn't taken. */
async function namespaceForNewHub(name: string, declared?: string | null): Promise<string> {
  if (declared) {
    await assertNamespaceFree(declared, null);
    return declared;
  }
  const base = namespaceFromName(name).slice(0, 30);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base}${n}`;
    try {
      await assertNamespaceFree(candidate, null);
      return candidate;
    } catch {
      if (n > 99) throw new Error(`Couldn't find a free namespace for hub "${name}". Give it one.`);
    }
  }
}

function assertEditableHub(id: string, action: string) {
  if (isBuiltInHub(id)) throw new Error(`${OFFICIAL_HUB.name} is built in and can't be ${action}. You can switch it off.`);
}

export class HubService {
  /**
   * Adds the official hub on first start. Later starts keep the user's on/off choice and
   * bring its name and address in line with this release, so a moved hub follows along.
   */
  static async ensureOfficialHub(): Promise<void> {
    const { id, name, type, target } = OFFICIAL_HUB;
    const current = await Hub.query().findById(id);
    if (!current) {
      await Hub.query().insert({ id, name, type, target, token: null, enabled: true, namespace: OFFICIAL_NAMESPACE });
    } else if (
      current.name !== name ||
      current.type !== type ||
      current.target !== target ||
      current.token ||
      current.namespace !== OFFICIAL_NAMESPACE
    ) {
      await Hub.query().patch({ name, type, target, token: null, namespace: OFFICIAL_NAMESPACE }).where({ id });
    }
  }


  /** The official hub first, then the user's own in the order they were added. */
  static async list(): Promise<Hub[]> {
    return Hub.query().orderByRaw('id = ? desc', [OFFICIAL_HUB.id]).orderBy('created_at');
  }

  static async listEnabled(): Promise<Hub[]> {
    return Hub.query().where({ enabled: true }).orderBy('created_at');
  }

  static async getById(id: string): Promise<Hub | null> {
    return (await Hub.query().findById(id)) ?? null;
  }

  static async add(data: {
    name: string;
    type: 'remote' | 'local_folder';
    target: string;
    token?: string | null;
    signingKeys?: string | string[] | null;
    autoUpdate?: boolean;
    /** The namespace for its plugins: given by the person, or declared in its hub.json. */
    namespace?: string | null;
  }): Promise<Hub> {
    const target = normalizeHubTarget(data.type, data.target);
    assertValidHubTarget(data.type, target);
    assertTokenFits(data.type, data.token);
    const signingKeys = normalizeSigningKeys(data.signingKeys);
    const namespace = await namespaceForNewHub(data.name, data.namespace?.trim().toLowerCase() || null);
    return Hub.query().insertAndFetch({
      namespace,
      id: generateIdentifier(),
      name: data.name,
      type: data.type,
      target,
      token: data.token?.trim() || null,
      signing_keys: signingKeys,
      auto_update: data.autoUpdate ?? true,
      enabled: true,
    });
  }

  /**
   * A `token` left out keeps the saved one; `null` or `''` removes it. The same for
   * `signingKeys`: left out keeps them, empty means the hub no longer signs.
   */
  static async update(
    id: string,
    data: Partial<{
      name: string;
      type: 'remote' | 'local_folder';
      target: string;
      token: string | null;
      signingKeys: string | string[] | null;
      autoUpdate: boolean;
      namespace: string;
    }>
  ): Promise<Hub> {
    assertEditableHub(id, 'edited');
    const { signingKeys, autoUpdate, namespace, ...fields } = data;
    const patch: Partial<Hub> = { ...fields };
    if (namespace !== undefined) patch.namespace = await HubService.checkNamespaceChange(id, namespace);
    if (signingKeys !== undefined) patch.signing_keys = normalizeSigningKeys(signingKeys);
    if (autoUpdate !== undefined) patch.auto_update = !!autoUpdate;
    if (data.type !== undefined || data.target !== undefined || data.token) {
      const current = await Hub.query().findById(id);
      if (!current) throw new Error(`Hub "${id}" not found`);
      const type = data.type ?? current.type;
      const target = normalizeHubTarget(type, data.target ?? current.target);
      assertValidHubTarget(type, target);
      assertTokenFits(type, data.token);
      if (data.target !== undefined) patch.target = target;
      // A hub turned into a folder has nothing to send its old token to.
      if (type === 'local_folder' && !('token' in patch)) patch.token = null;
    }
    if ('token' in patch) patch.token = patch.token?.trim() || null;
    const record = await Hub.query().patchAndFetchById(id, patch);
    if (!record) throw new Error(`Hub "${id}" not found`);
    return record;
  }

  /**
   * A hub's namespace can change only while no plugin has been installed from it: installed
   * plugins, and the workflows pinned to them, are named with it. Returns the new namespace.
   */
  static async checkNamespaceChange(id: string, namespace: string): Promise<string> {
    const value = String(namespace ?? '').trim().toLowerCase();
    const current = await Hub.query().findById(id);
    if (!current) throw new Error(`Hub "${id}" not found`);
    if (value === current.namespace) return value;
    if (await PluginHubLink.query().where({ hub_id: id }).first()) {
      throw new Error(
        `Hub "${current.name}" already has plugins installed under the namespace "${current.namespace}", ` +
          `and workflows are pinned to them, so it can't change.`
      );
    }
    await assertNamespaceFree(value, id);
    return value;
  }

  /**
   * Takes the namespace a hub declares in its hub.json, while no plugin has been installed
   * from it and the namespace is free. Returns the hub's namespace after.
   */
  static async adoptDeclaredNamespace(hub: Hub, declared: string | null | undefined): Promise<string | null | undefined> {
    const value = String(declared ?? '').trim().toLowerCase();
    if (!value || value === hub.namespace || hub.id === OFFICIAL_HUB.id) return hub.namespace;
    try {
      const namespace = await HubService.checkNamespaceChange(hub.id, value);
      await Hub.query().patch({ namespace }).where({ id: hub.id });
      hub.namespace = namespace;
    } catch {
      // Keeps its own: plugins are installed under it, or another hub has that namespace.
    }
    return hub.namespace;
  }

  /**
   * Whether anything from this hub updates by itself. Allowed on the official hub too, like
   * switching it off: an organization may want every Tipeline Hub update reviewed first.
   */
  static async setAutoUpdate(id: string, autoUpdate: boolean): Promise<Hub> {
    const record = await Hub.query().patchAndFetchById(id, { auto_update: !!autoUpdate });
    if (!record) throw new Error(`Hub "${id}" not found`);
    return record;
  }

  static async remove(id: string): Promise<void> {
    assertEditableHub(id, 'removed');
    await Hub.transaction(async (trx) => {
      // Application-level cascade: the link tables declare ON DELETE CASCADE
      // on hub_id, but SQLite only enforces/cascades FKs when
      // `PRAGMA foreign_keys = ON`, which this codebase deliberately never
      // sets (see 20260928000002_normalize_hub_links.js's comment — turning
      // that pragma on previously cascade-deleted pipeline/schedule rows
      // during an unrelated migration). Delete the link rows explicitly
      // instead of relying on the DB-level cascade.
      await TaskHubLink.query(trx).delete().where({ hub_id: id });
      await AppHubLink.query(trx).delete().where({ hub_id: id });
      await PluginHubLink.query(trx).delete().where({ hub_id: id });

      const count = await Hub.query(trx).deleteById(id);
      if (!count) throw new Error(`Hub "${id}" not found`);
    });
  }

  static async setEnabled(id: string, enabled: boolean): Promise<Hub> {
    const record = await Hub.query().patchAndFetchById(id, { enabled });
    if (!record) throw new Error(`Hub "${id}" not found`);
    return record;
  }

  static async markChecked(id: string): Promise<void> {
    await Hub.query().patch({ last_checked_at: new Date().toISOString() } as any).where({ id });
  }
}
