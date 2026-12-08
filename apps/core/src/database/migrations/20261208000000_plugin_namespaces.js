/**
 * Plugin namespaces (docs/internals/plugin-namespaces.md).
 *
 * - `hub.namespace`: where a hub's plugins come from. Tipeline Hub is `tipeline`; any other
 *   hub gets one made from its name (a hub can declare its own in hub.json, adopted later
 *   while no plugin has been installed from it).
 * - `plugin.group` becomes the plugin's key, `<namespace>/<group>`: `tipeline/gmail` for a
 *   plugin from Tipeline Hub, the hub's namespace for another hub, `local` for one added
 *   by hand. The unique index on `group` stays: keys are unique.
 * - Every stored workflow step that names a plugin by its plain group is pinned to the key
 *   of the plugin installed under that group now (there is at most one today), so each
 *   workflow keeps running with the same plugin: workflows, their saved versions, workflows
 *   in the Trash, and runs that can still continue (running or paused). Finished runs keep
 *   their history as it was.
 *
 * @param { import("knex").Knex } knex
 */

const OFFICIAL_HUB_ID = 'tipeline-hub';

function namespaceFromName(name) {
  const slug = String(name ?? '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 32);
  return slug.length >= 2 ? slug : `hub${slug}`;
}

function forEachStep(actions, visit) {
  if (!Array.isArray(actions)) return;
  for (const step of actions) {
    if (!step || typeof step !== 'object') continue;
    visit(step);
    forEachStep(step.params?.actions, visit);
    if (Array.isArray(step.params?.statements)) {
      for (const statement of step.params.statements) forEachStep(statement?.actions, visit);
    }
  }
}

/** Rewrites plain plugin groups in a workflow document; true when something changed. */
function pinDocument(doc, keyByGroup) {
  let changed = false;
  forEachStep(doc?.pipeline?.actions, (step) => {
    if (typeof step.group !== 'string' || step.group.includes('/')) return;
    const key = keyByGroup.get(step.group);
    if (!key) return;
    step.group = key;
    changed = true;
  });
  return changed;
}

/** Pins a stored workflow (JSON text); returns the new text, or null when nothing changed. */
function pinText(text, keyByGroup) {
  if (typeof text !== 'string' || !text) return null;
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  return pinDocument(doc, keyByGroup) ? JSON.stringify(doc) : null;
}

export async function up(knex) {
  await knex.schema.alterTable('hub', (table) => {
    table.string('namespace').nullable();
  });

  // Hub namespaces, unique on this machine.
  const taken = new Set(['tipeline', 'local']);
  const hubs = await knex('hub').select('id', 'name').orderBy('created_at');
  const namespaceOf = new Map();
  for (const hub of hubs) {
    let namespace;
    if (hub.id === OFFICIAL_HUB_ID) {
      namespace = 'tipeline';
    } else {
      const base = namespaceFromName(hub.name).slice(0, 30);
      namespace = base;
      for (let n = 2; taken.has(namespace); n++) namespace = `${base}${n}`;
      taken.add(namespace);
    }
    namespaceOf.set(hub.id, namespace);
    await knex('hub').where({ id: hub.id }).update({ namespace });
  }

  // Plugin keys.
  const plugins = await knex('plugin')
    .leftJoin('plugin_hub_link as phl', 'phl.plugin_id', 'plugin.id')
    .select('plugin.id', 'plugin.group', 'phl.hub_id');
  const keyByGroup = new Map();
  for (const plugin of plugins) {
    if (plugin.group.includes('/')) continue;
    const namespace = plugin.hub_id ? (namespaceOf.get(plugin.hub_id) ?? 'local') : 'local';
    const key = `${namespace}/${plugin.group}`;
    keyByGroup.set(plugin.group, key);
    await knex('plugin').where({ id: plugin.id }).update({ group: key });
  }
  if (!keyByGroup.size) return;

  // Pin stored workflows to those keys.
  for (const row of await knex('task').select('id', 'source')) {
    const next = pinText(row.source, keyByGroup);
    if (next) await knex('task').where({ id: row.id }).update({ source: next });
  }
  for (const row of await knex('task_revision').select('id', 'source')) {
    const next = pinText(row.source, keyByGroup);
    if (next) await knex('task_revision').where({ id: row.id }).update({ source: next });
  }
  for (const row of await knex('pipeline').whereIn('status', ['running', 'paused']).select('id', 'source')) {
    const text = typeof row.source === 'string' ? row.source : JSON.stringify(row.source);
    const next = pinText(text, keyByGroup);
    if (next) await knex('pipeline').where({ id: row.id }).update({ source: next });
  }
  for (const row of await knex('trash_item').where({ kind: 'task' }).select('id', 'data')) {
    let data;
    try {
      data = JSON.parse(row.data);
    } catch {
      continue;
    }
    const next = pinText(data?.row?.source, keyByGroup);
    if (!next) continue;
    data.row.source = next;
    await knex('trash_item').where({ id: row.id }).update({ data: JSON.stringify(data) });
  }
}

/** Takes the namespaces off plugins again. Workflows stay pinned (a key with no plugin is reported as missing). */
export async function down(knex) {
  for (const plugin of await knex('plugin').select('id', 'group')) {
    if (plugin.group.includes('/')) {
      await knex('plugin').where({ id: plugin.id }).update({ group: plugin.group.slice(plugin.group.indexOf('/') + 1) });
    }
  }
  await knex.schema.alterTable('hub', (table) => {
    table.dropColumn('namespace');
  });
}
