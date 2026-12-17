# Plugin namespaces (design)

**Status:** built (tipeline branch `feat/org-hubs`). Notes on what differs from the proposal
are marked *Built:*.

## The problem

A workflow step names its plugin by a short group: `group: gmail`, `name: sendEmail`. Every
hub can publish a plugin with the group `gmail`, and they can be different plugins with
different actions, or the same action names doing different things. Today Core allows one
plugin per group on a machine, so:

- installing a second hub's `gmail` is refused ("already uses that name"), and there is no
  real way to switch: Remove only deletes the database row, and the folder loads again on
  the next start, as a plugin "added by hand";
- a workflow from one hub silently runs with whatever `gmail` is installed, from any hub;
- the hub picker and "plugin from another hub" warnings added on `feat/org-hubs` only work
  around this.

Checks that already exist and stay: installing a workflow fails when a step calls an
action the installed plugin doesn't have, or passes params its schema rejects; a plugin
update that would break installed steps is held back.

## The idea

A plugin's identity becomes **namespace + group**, written `tipeline/gmail`. The namespace
says where the plugin came from. Plugins with the same group from different namespaces are
installed side by side, and every installed workflow step names exactly one of them.

| Where the plugin came from | Namespace | Example key |
|---|---|---|
| Tipeline Hub | `tipeline` (reserved) | `tipeline/gmail` |
| Another hub | the namespace the hub declares | `acme/gmail` |
| Added by hand (`npm run sync`, a folder copied in) | `local` (reserved) | `local/gmail` |

Core's own groups (`system`, `http`, `file`, …) have no namespace and never get one.

Shown to people as **Gmail (Tipeline Hub) › sendEmail**, the plugin's name and its source.
The key `tipeline/gmail.sendEmail` appears where a precise name is needed (YAML, CLI,
errors).

## Decisions

### 1. Each hub declares its namespace

`hub.json` gets an optional top-level `"namespace": "acme"`: lowercase letters and digits,
2–32 characters. It's portable: the same hub has the same namespace on every machine, unlike
the hub's id in Tipeline (local folder hubs get a random id per machine).

- Stored on the hub record when the hub is added, and shown in the hub's settings.
  *Built:* a hub that can't be reached when it's added takes its declared namespace later,
  just before its first plugin is installed (`HubService.adoptDeclaredNamespace`).
- A hub that doesn't declare one gets one made from its name (`Local Hub #1` → `localhub1`),
  shown with a note that the hub doesn't declare it. Editable in the hub's settings until a
  plugin has been installed from that hub; fixed after that.
- Two hubs can't have the same namespace on one machine. Adding a hub whose namespace is
  taken is refused, naming the hub that has it.
- Changing `namespace` in a hub's `hub.json` later doesn't change it in Tipeline (the
  installed plugins and the workflows pinned to them keep their names); the hub's settings
  show the mismatch.

### 2. Reserved namespaces are protected

- `tipeline` belongs to Tipeline Hub only. Its items are already signature-checked with
  the keys Tipeline ships, so a fake `tipeline/gmail` can't be installed. Any other hub
  declaring `tipeline` is refused.
- `local` is for plugins added by hand; no hub can declare it.
- A namespace's owner is the hub that has it on this machine. A hub with signing keys can
  only be replaced (removed and added again under the same namespace) by a hub with the same
  keys, so an unsigned copy can't take over a signed hub's namespace.

### 3. `/` separates namespace and group

`tipeline/gmail.sendEmail`. A dot inside the namespace would make `a.b.c` ambiguous in the
many places that read `group.action` (errors, docs, capability lists, the Assistant).
Nothing in Core splits a group on `/`.

### 4. Workflow files may say plain `gmail`; installed workflows never do

A workflow file can name a plugin plainly (`group: gmail`) or exactly
(`group: tipeline/gmail`). When a workflow is installed, imported, saved from the builder
or drafted by the Assistant, every plain plugin group is **resolved once and stored
qualified**, so an installed workflow can't drift to another plugin later.

A plain group resolves to, in order:

1. **Workflow from a hub:** that hub's own plugin (`<hub namespace>/gmail`), installed or
   offered by that hub.
   **Workflow not from a hub** (a file, the builder, the Assistant): `local/gmail`, if
   installed, so a plugin you're developing is used by your own workflows.
2. `tipeline/gmail`, installed or offered by Tipeline Hub.
3. The only installed plugin with that group, if there's exactly one.

Among installed plugins, rules 2 and 3 look at the ones turned on first, and only at all of
them when none is on. So with `tipeline/drush` off and `localhub/drush` on, a file installed
from disk gets `localhub/drush`, not the plugin that's off. Rule 1 doesn't: the workflow's own
hub's plugin (or `local/`) wins even while it's off, since a new plugin starts off.
4. Otherwise it's ambiguous or missing: the install dialog lists every hub that offers a
   plugin with that group (the picker from `feat/org-hubs`), and the person picks.

A step resolved to a namespace other than the workflow's own hub (rule 2 or 3, or a pick) is
shown in the install dialog: "Uses Gmail from Tipeline Hub". No "Install anyway" step: the
workflow is pinned to that exact plugin, which is what makes it safe.

`tipeline workflow run <file>` (not installed) resolves the same way each time it runs,
without storing anything.

### 5. Existing data is pinned once, on the first start

A Core migration, run once:

1. Plugins get their namespace: `tipeline` if installed from Tipeline Hub, the hub's
   namespace if from another hub, `local` otherwise.
2. Every stored plain plugin group is rewritten to the key of the plugin installed now
   under that group (there is at most one today): in `task.source`, `task_revision.source`,
   workflows in the Trash (`trash_item.data`), and runs that can still resume (`pipeline.source`
   of paused or waiting runs). Finished runs keep their history as it was.
3. A step whose plugin isn't installed stays plain and is resolved when it is.
   *Built:* `TaskService.pinStoredPlugins` runs when Core starts, after a plugin rescan, and
   after a plugin is installed from a hub.

So your workflows keep running with the same plugin as before, now named exactly. The
migration can't be undone automatically; the database is backed up before it runs.

## What changes where

**Core**
- `plugin` table: `namespace` column; the unique index on `group` becomes unique on
  `(namespace, group)`. `hub` table: `namespace` column.
- `PluginLoader`: registers each plugin under its key (`tipeline/gmail`) in every registry
  (actions, params, schema, docs, returns, rules, cacheable). The "group conflict" skip
  applies only to the same key. Lookups by `action.group` keep working because stored steps
  carry the key.
- `HubSyncService`: plugin installs go to the hub's namespace; `checkGroupFree` checks the
  key. Workflow and app installs resolve plain groups (decision 4) before validating.
- Remove a plugin: really uninstalls (unloads its actions, moves its folder to a backup,
  deletes its row and hub link), after listing the workflows that use it.
  *Built:* `PluginLoader.uninstall`; the backup is `~/.tipeline/removed-plugins/`, and only a
  folder inside `~/.tipeline/plugins/` is ever moved.
- A plugin keeps the key it was registered with as long as its folder stays put, so removing
  a hub (which drops its plugins' hub links) never renames them.
- `PluginUpdateCheck`, `pluginUsage`, plugin on/off, `ActionFactory`, `declaredReturnType`,
  `CacheKey`, `WorkflowAuthoring` (the Assistant's action list) and
  `TaskValidation`: by key.
- `HubWorkflowCatalog`: missing plugins by key; the picker's offers come from the
  resolution rules. The `otherPlugins` warning and `assertPluginsFromHub` from
  `feat/org-hubs` are replaced by resolution.

**Desktop**
- Workflow builder: the "Custom plugins" section becomes "Plugins"; each plugin shows its
  source (Gmail · Tipeline Hub). Steps show the source next to the plugin name when more than
  one plugin with that group is installed.
- Plugins page and detail: a Source column; Remove warns with the workflows using it.
- Hub install dialog: the picker for ambiguous or missing plugins; offers from hubs that
  don't sign say **Not signed**.
- Hub settings: the hub's namespace.

**CLI**: `plugin list` shows keys; `plugin enable|disable|remove` take a key, or a plain group when
only one is installed; `hub list` shows namespaces; `hub add --namespace`; `hub install --use <group>=<key>`
picks a plugin when several could be meant.

**tipeline-catalog**: `hub.json` declares `"namespace": "tipeline"`; `check` refuses a
plugin group with `/`. Workflows keep plain groups.

## Not changing

- Signatures sign type, identifier, version and checksum. The namespace isn't signed per
  item; it's protected by decision 2.
- A plugin's own `group` export stays plain (`gmail`). Plugin authors don't change anything.
- Core action groups.

## Tests

- Unit and real-database tests for each resolution rule, the migration (on a copy of a
  database shaped like a real one), namespace clashes and reserved names, Remove, and two
  plugins with the same group running side by side in one Core.
- Desktop component tests for the builder list, the install dialog and the plugin pages.
- **In the running app**, before hand-off, each of these:
  1. Local Hub #1's Telegram installs next to Tipeline Hub's; its workflow uses it, and
     your existing Telegram workflows keep using Tipeline Hub's.
  2. Google Docs from Tipeline Hub installs while Local Hub #1's is installed.
  3. A workflow from a hub without that plugin uses Tipeline Hub's, and says so.
  4. The builder lists both Telegrams with their source; a step added from each runs with
     its own.
  5. Remove takes a plugin away for good (still gone after a Core restart).
  6. An unsigned hub's offer says Not signed.
  7. A hub declaring `tipeline` is refused.
  8. Your existing workflows run unchanged after the migration.

## Order of work

1. Namespaces and keys in Core (tables, loader, registries, lookups), with the migration.
2. Resolution on install, import, builder save and Assistant drafts; replace the
   `feat/org-hubs` warnings.
3. Remove as a real uninstall.
4. Desktop: builder, plugin pages, install dialog, hub settings.
5. CLI, docs, tipeline-catalog.
6. The in-app checks above.

All on `feat/org-hubs` (stacked on `feat/hub-trust`), or a new branch from it if you'd
rather review the hub-trust parts separately.
