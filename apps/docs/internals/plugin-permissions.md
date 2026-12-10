# Plugin permissions (design)

**Status:** stage 1 released (tipeline #6); stage 2 built on branch `feat/plugin-hosts`
(`src/plugin/PluginHosts.ts`, `src/plugin/host/pluginHost.mjs`); stage 3 not started. *Built:* notes mark where stage 1 differs from the proposal.

## The problem

A plugin is JavaScript that runs inside Core with everything Core can do: read and write any
file the user can, run programs, reach any address, read Core's memory (other plugins' data,
tokens in run variables). Signatures (`hub/HubSignature.ts`) prove *who* published a plugin
and that it wasn't changed; they say nothing about *what it does*.

What happens today, from the code:

- **Plugin code runs even while the plugin is off.** `PluginLoader.loadPlugin` imports every
  plugin folder's `index.mjs` on every scan (Core start, opening the Plugins page, after an
  install), and only then checks whether it's turned on. A plugin's top-level code runs the
  moment its folder exists. "New plugins start turned off" doesn't stop that.
- **Installing runs the code too.** `PluginLoader.inspect` imports the staged package to read
  its group, version, actions and params (`HubSyncService.applyPluginPackage`), before anyone
  turned it on.
- **Runs** call plugin actions in Core's process (the run workers are threads of it).
- Plugins can receive **live objects** from Core: Drush gets the SSH connection from
  `ssh.connect` and calls `connection.execCommand(…)`; plugins call `task.getFilePath()`.

What the existing catalog plugins use (imports in `tipeline-catalog/plugins/*/index.mjs`):

| Uses | Plugins |
|---|---|
| network (`fetch`) | all 23 |
| files (`node:fs`) | discord, drush, github, gmail, google-docs, google-drive, onedrive, outlook, slack, telegram |
| runs programs (`node:child_process`) | drush |
| a live Core object | drush (SSH connection) |

(drupal imports `node:http` only for its table of status names; excel and stripe use
`node:zlib` and `node:crypto`, which need no permission.)

## What Node can enforce (checked, not assumed)

Core runs on Node 24 (CLI: the user's Node; Desktop: Electron 41's Node 24.18). Node's
permission model (`node --permission`) is **per process** and covers file reads and writes
(per path), child processes, worker threads, native addons, WASI and the inspector. Tried
on both: with `--permission`, writing a file and `child_process` fail with
`ERR_ACCESS_DENIED`, but **`fetch` to any address still works: Node 24 has no network
permission.** So:

- Files and programs can be really enforced, but only by running plugins in their own
  process (the flags apply to a whole process, and Core itself needs full access).
- Network can be declared, shown and checked on the path Tipeline provides, but not truly
  enforced on Node 24. The doc says so wherever it matters, and the UI never claims more.

## Goals

1. People see what a plugin can do **before installing it**, in plain words, and again when an
   update asks for more.
2. A plugin that isn't turned on **never runs**: not at install, not at scan.
3. What a plugin declared is **enforced** for files and programs; a plugin can't read Core's
   memory or other plugins' data.
4. Existing plugins keep working; ones that don't declare are clearly marked.

Not goals: stopping a plugin from misusing what it was granted (a plugin allowed to reach
`api.example.com` can send data there), or protecting against Core itself.

## Decisions

### 1. Plugins declare permissions in `package.json`, not in code

```json
{
  "name": "tipeline-plugin-gmail",
  "version": "1.1.2",
  "tipeline": {
    "group": "gmail",
    "permissions": {
      "network": ["gmail.googleapis.com", "oauth2.googleapis.com"],
      "files": "workflow",
      "programs": false
    }
  }
}
```

- `package.json` is read as data, so Core knows a plugin's group, version and permissions
  **without running any of its code** (goal 2). Every plugin already ships one (hub installs
  need it).
- It's inside the signed zip, so the declaration can't be changed without breaking the
  checksum and signature. `pack` also copies it into the catalog item (`permissions`), so the
  hub page and the install dialog show it before anything is downloaded; after download, Core
  refuses a package whose declaration differs from what the catalog showed.

### 2. The permissions

| Key | Values | Shown as |
|---|---|---|
| `network` | list of hosts (`api.github.com`, `*.googleapis.com`), `"workflow"`, or `"any"` | "Connects to api.github.com" / "Connects to the addresses your workflows give it" / "Connects to any address" |
| `files` | `false`, `"workflow"`, `"read"`, `"write"` | nothing / "Reads and writes files your workflows point it to" / "Reads files anywhere" / "Reads and writes files anywhere" |
| `programs` | `false`, `true` | "Runs programs on this computer" |

- `"workflow"` (the common case: attachments, downloads, exports): files the workflow names in
  its params, resolved against the workflow's folder, plus the plugin's own folder. Enforced
  by granting exactly those paths to the plugin's process for the run (decision 4).
- Plugins never read environment variables or Core's settings (already a catalog rule:
  secrets come in as params); the plugin process gets an empty environment.
- Live Core objects (an SSH connection passed in a param) need no extra permission: using
  them goes through Core (decision 4), which only lets a plugin use objects the workflow
  passed it.
- No declaration at all = **"Not declared: full access"**, shown as a warning.
- *Built:* `network: "workflow"` was added for plugins whose address is a param (Drupal's site
  URL): "any" would have been true but misleading. Ranked hosts < workflow < any when an
  update is compared.

### 3. No plugin code runs until it's turned on (stage 1)

- Scans read `package.json` (`tipeline.group`, `version`, `name`) to list a plugin; code is
  imported only for plugins that are turned on. A plugin without `tipeline.group` in its
  `package.json` (older ones, ones added by hand) is listed by folder name as "needs turning on
  to be read", and imported only once turned on.
- Installing reads the staged `package.json`; the update checks that need the actions and
  params (does this update break saved steps?) run the plugin's code in a separate process
  with no permissions at all (no files beyond its folder, no programs; network can't be
  blocked on Node 24, see above), and only for a plugin the user had turned on.
- *Built:* `PluginLoader.inspect` spawns `process.execPath --permission
  --allow-fs-read=<real path of the folder>` with an empty environment (`ELECTRON_RUN_AS_NODE`
  under Desktop). Node compares real paths, so the folder is resolved first (macOS `/var` →
  `/private/var`). A package without a manifest from a hub has its group read this way at
  install, and the install passes it to the loader.

### 4. Plugins run in their own process (stage 2)

Checked before planning (2026-12-09, Node 24.15 and Electron's 24.18): a process started by
`child_process.fork` with `--permission` talks to Core over IPC (`serialization: 'advanced'`
keeps Buffers and Dates), and inside it writing a file or reading outside the allowed folder
fails. That's the base.

**One process per plugin, not per action.** Core starts a plugin's process (its *host*) the
first time a step uses it and reuses it for every later step and run; it stops after a few
idle minutes, when the plugin is turned off, updated or removed, and when Core stops. The run
workers (threads of Core) each keep their own hosts. A crash or hang fails the step that was
running, never Core.

**Core no longer imports plugin code at all.** What it needs to list and check a plugin (its
actions, params, docs, rules, returns, cacheable actions) is read once per version in the
restricted `inspect` process (stage 1) and kept; each action in the registries becomes a small
function that sends the call to the plugin's host.

**Flags, from the declaration:**

| Declared | Host starts with |
|---|---|
| always | `--permission`, read access to its own folder, an empty environment (plus `TZ`) |
| `files: "workflow"` | read/write for exactly the files the step names (below) |
| `files: "read"` / `"write"` | read anywhere / read and write anywhere |
| `programs: true` | `--allow-child-process`, and `PATH`/`HOME` in its environment |
| not declared | no `--permission` at all: full access, but still out of Core's memory |

**"Files your workflows point it to" needs the plugin to say which params are files.** Core
can't guess: GitHub's `path` is a path in a repository, Gmail's `folder` is where attachments
are saved, Discord's `files` is a list. So `PluginParamDef` gains `file: "read" | "write"`
(write includes creating the file or folder). Before a call, Core resolves those params the way
plugins do (relative to the workflow file, `~` expanded; a list of paths for list params) and
grants exactly those. Node fixes a process's permissions when it starts, so a call naming files
the current host wasn't started with gets a host started for them (for file plugins that's in
practice one host per run). Every catalog plugin with `files: "workflow"` marks its params
(about 15 params in 10 plugins), and `check` requires a mark on any plugin declaring
`"workflow"`.

**Programs mean full access.** Node's permissions don't reach a program a plugin starts: Drush
running `drush` or `ssh` can do anything you can. The UI says "Runs programs on this computer
(full access)" rather than suggesting a limit that isn't there.

**Live objects stay in Core.** A param holding a live object (the SSH connection Drush gets
from `ssh.connect`) is sent to the host as a stand-in with the same methods; calling one asks
Core to run it on the real object, for objects that call's params carried only. `task` is a
stand-in with `getFilePath()`.

**What it doesn't change:** workflows, steps, results and plugins' code stay the same (plugins
only add `file` marks to params). The first call after a host stopped waits a fraction of a
second for it to start.

*Built:* a host that stops hearing Core's ping for a minute (and has nothing running) exits by
itself, since a run thread that's ended can't stop the hosts it started. A write to a path
that doesn't exist yet is granted from its first missing folder, with Node's wildcard form
(`<folder>/*`): Node treats a grant on a missing path as a file otherwise. Each host gets its
own temp folder (`TMPDIR`), read/write, removed when it stops. What plugins export is cached
in `~/.tipeline/plugin-cache/` by a hash of their files, so run threads don't each start a
reader process.

**Tests:** every catalog plugin's unit tests and demos keep passing through a host; a host with
nothing declared can't read or write outside its folder; `"workflow"` grants only the named
files; Drush runs through an SSH stand-in; a crashing plugin fails the step and Core stays up;
in the running app, a workflow per file plugin.

### 5. Network (stage 3, when Node allows it)

On Node 24, `network` is declared, shown, reviewed on updates and checked by `check` in the
catalog (hosts in the code must be declared), but a plugin could still connect elsewhere.
Real enforcement needs either Node's network permission once the Node that Core and Electron
use has one, or routing the host's traffic through a proxy in Core that only lets declared
hosts through. Decide when stage 2 is done; until then the UI says "Connects to …" (what it
declared), never "can only connect to …". *Built on macOS* (2026-12-09): the macOS sandbox lets a host connect only to its proxy in Core,
which lets through the declared hosts. See [trust for organizations, decision
4](/internals/organization-trust#_4-operating-system-sandbox-and-network-enforcement).

### 6. Updates that ask for more are held

An update whose declared permissions are wider than the installed version's (a new host, files
from `false` to `"workflow"`, `programs` turned on) waits for review like a major version, even
with automatic updates on, and the review dialog says what it now asks for. Narrower or equal
permissions update as before.

### 7. Undeclared plugins

- Installed plugins without a declaration keep working, marked "Not declared: full access" on
  the Plugins page and when turning one on. In stage 2 they run in a host with full access
  (still out of Core's memory).
- Tipeline Hub requires a declaration for every plugin from the next catalog release: the
  catalog's `check` refuses a plugin without one, and checks it against the code (`node:fs`
  needs `files`, `node:child_process` needs `programs`, `fetch` hosts must be declared).
- Other hubs: a plugin without a declaration installs with the warning. (A later release could
  refuse them from hubs with signing keys; not now.)

## What changes where

**Core:** `PluginLoader` (manifest scan, import only when on), `HubSyncService` (permissions
check on install and update; hold wider updates), a plugin host (stage 2: process, messages,
live-object stand-ins), `pluginUsage` unchanged. Hub catalog item gains `permissions`.

**Desktop:** permissions in the hub item drawer, the install dialog, the plugin's page and when
turning a plugin on; "Not declared: full access" warning; update review shows added
permissions.

**CLI:** `hub install plugin` and `plugin enable` print the permissions; `plugin list` marks
undeclared ones.

**tipeline-catalog:** `tipeline` block in every plugin's `package.json` (23 plugins, from the
table above), `check` compares it with the code, `pack` copies it into `hub.json`, the hub
site shows it on plugin pages.

## Tests

- Stage 1: a plugin that's off never has its code imported (a plugin whose top-level code
  writes a marker file; the marker never appears until it's turned on); install reads the
  manifest; wider-permission updates are held; catalog/package mismatch refused.
- Stage 2: a host with `files: false` can't read outside its folder or write anywhere; one with
  `programs: false` can't spawn; `"workflow"` grants exactly the param paths; Drush runs
  through an SSH stand-in; a crashing plugin fails the step and Core stays up; every catalog
  plugin's demo still passes.
- In the running app: install, turn on, run and update a plugin from each permission kind.

## Order of work

1. **Stage 1** (Core, Desktop, CLI, catalog): manifests, no code until turned on, permissions
   shown everywhere, wider updates held, every catalog plugin declared.
2. **Stage 2:** plugin hosts with enforced files and programs, live-object stand-ins.
3. **Stage 3:** network enforcement, when Node allows it or with an egress proxy.

Stage 1 alone closes the "runs while off" gap and makes permissions visible; stage 2 is what
makes them more than a promise.
