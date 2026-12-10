# Trust for organizations (design)

Status: 2026-12-09. All four decisions are built (branch `feat/script-quickjs`); decision 4 on
macOS only so far. Decided so far: scripts move to QuickJS (decision 1); held workflow updates (decision 2)
and organization policy (decision 3) go ahead; the operating-system sandbox (decision 4) comes
later, starting with `sandbox-exec` on macOS.

## The problem

Tipeline 0.2.0 and 0.3.0 made plugins safer to install: they declare what they use, they run
nothing while turned off, and each one runs in its own restricted process
([plugin permissions](/internals/plugin-permissions)). An organization's security review will
look past plugins, though, and find these gaps:

1. **Workflow scripts run inside Core.** `script.runScript` runs the code in
   [vm2](https://github.com/patriksimek/vm2) in Core's own process
   (`apps/core/src/action/actions/script/actions.ts`). vm2 has had several sandbox escapes,
   and a reviewer will flag it on sight. An escape gets everything Core has: the database,
   `~/.tipeline/.env`, every token, every file the user can open. About 30 workflows and demos
   in the catalog use scripts, so a hub workflow can run code with more access than any plugin.
2. **Workflow updates could do more without asking.** Tipeline already works out what a
   workflow can do from its steps (`packages/schemas/src/capabilities.ts`: runs programs,
   servers and databases, changes files, add-on code, sends data, reads files, scripts) and
   shows it on the workflow's Overview, before a hub install, on the hub site and in the
   update review. But an automatic minor update installed even when it added a capability, so
   a workflow could start running programs without anyone looking.
3. **Nothing can be set for the whole organization.** Every rule is the user's choice.
   IT can't say "only the official hub", "no plugins that run programs" or "no undeclared
   plugins", and can't deploy that to every machine.
4. **Node's permission model is not a security boundary.** Node's docs say it "does not
   protect against malicious code" and call it a "seat belt" for trusted code. Plugin hosts
   stop mistakes and casual misuse; code written to break out of Node's checks can.
5. **Plugin network access isn't enforced.** Plugins declare their hosts, but on Node 24 a
   plugin can still connect anywhere (plugin permissions, stage 3).

The docs and the UI must not claim more than what's enforced: plugin hosts are "restricted",
not "isolated", until decision 4.

## Goals

- Code that came from a hub runs outside Core, with the least access that still works.
- Before installing or updating a workflow, the user sees what it does, in the same terms as
  plugin permissions, and an update that does more waits for review.
- An organization can set rules once (allowed hubs, allowed permissions, auto-update) and
  deploy them to every Desktop, CLI and Server install, and users can't change them.
- Everything shown to users is true. Where something isn't enforced, the UI says what was
  declared, not what is allowed.

Not goals: protecting against a user who wants to get around their own machine's rules (they
own the machine; policy is for honest users and their organizations), and sandboxing Core's
own actions (they are Tipeline's code).

What carries most of the trust is decisions 1–3 together with what's already built: only
signed, reviewed code gets installed (signed hubs plus policy), and the user and their IT can
see and limit what it does (declared permissions plus workflow capabilities). Decision 4 adds
containment for code written to escape, where the operating system allows it.

## Decisions

### 1. Scripts run in QuickJS (WebAssembly), in a restricted process

**What changes:** `script.runScript` (and the editor's preview, which shares `execute`) stops
using vm2. The code runs in **QuickJS compiled to WebAssembly**
([`quickjs-emscripten`](https://github.com/justjake/quickjs-emscripten)), inside a host
process started like a plugin host with nothing allowed: `--permission`, no file grants, no
child processes, empty environment.

**Why it's a boundary:** WebAssembly code can only call the functions it's given. The script
has no `process`, no `require`, no Node and no host objects unless Core copies them in, and a
bug in QuickJS only corrupts the script's own memory. The script docs already promise exactly
that ("plain JavaScript, not Node.js"), so the documented behaviour doesn't change. The
restricted process is a second layer.

**Cost:** the package is about 2.4 MB unpacked, the release engine about 650 KB of
WebAssembly; maintained (0.32.0, February 2026). QuickJS is an interpreter with no JIT, so
heavy loops run much slower than in V8; workflow scripts are short (reshape a list, build
text, work out a date) and stay in milliseconds. A script crunching tens of thousands of rows
would notice. The code change is small: `execute()` keeps the same inputs and outputs.

**Options compared:**

| Option | Boundary | Why not |
|---|---|---|
| vm2 (today) | Same V8 heap as Core; escapes found repeatedly | The problem |
| `node:vm` | Node says it is not a security mechanism | Not a boundary |
| [`isolated-vm`](https://github.com/laverdet/isolated-vm) | Separate V8 isolate; fast (JIT) | Native module rebuilt for every Electron and Node version, Electron support not stated, needs `--no-node-snapshot`, in maintenance mode |
| OS sandbox (decision 4) around a Node process | Holds where available | Not available the same way everywhere (below); where missing, scripts would fall back to Node's checks |
| **QuickJS in WebAssembly** | Separate engine, same on every OS, nothing to install | Slower for heavy work, partial `Intl` |

**What scripts keep:** `context` values (copied in as JSON; dates arrive as dates, live
objects already didn't go through), `log()`, `Math`, `JSON`, `Date`, `RegExp`,
`async`/`await`. Built: a 30-second timeout (QuickJS's interrupt handler) and a 256 MB memory
limit, each failing the step with a message that says which. Results come back as JSON-safe
data, as with vm2's JSON round trip.

**What QuickJS lacks, and what was done:** QuickJS has no `Intl`, and its `toLocale…`
methods ignore the locale, while catalog workflows use `toLocaleDateString('sv')` (for
`YYYY-MM-DD`) and `toLocaleString('en-US')`. The host gives the script `toLocaleString`,
`toLocaleDateString`, `toLocaleTimeString`, `Intl.DateTimeFormat` and `Intl.NumberFormat`
backed by Node's own `Intl`, so they give the same text as before. Other `Intl` formatters
aren't there. `Buffer` was there under vm2 and isn't now: no script in the catalog or
`examples/` uses it, but a user's own workflow might, and would now fail with "Buffer is not
defined" (say so in the release notes). `btoa`/`atob` cover base64. An `await` on a promise nothing can settle fails at
once, since nothing in a script can settle it later.

**Checked:** all 215 script steps in the catalog and `examples/` (108 files) parse in QuickJS;
it runs from a run thread under Node 24 and Electron 41; the host process can't read or write
files, run programs or start threads, and gets an empty environment. The first script after
the host starts waits 50–100 ms; a script mapping over 100,000 numbers takes about 45 ms.

**Process reuse:** one script host per Core thread (each run thread has its own), started on
first use, reused for later script steps, stopped after five idle minutes
(`apps/core/src/action/actions/script/ScriptHost.ts`, host in `host/scriptHost.mjs`). Each
script gets a fresh QuickJS runtime, so scripts can't see each other's globals. A host that
dies fails the scripts it was running; the next script starts a new one.

### 2. Workflow updates that can do more wait for review

**Already there (found while building this):** capabilities, worked out from the saved steps
and the sub-workflows they run (`workflowCapabilities` in `@tipeline/schemas`, labelled by
`capabilityReport` in Core). Desktop shows them on the workflow's Overview, in the hub drawer
before installing, and as "new access" in the update review; the CLI prints them with
`tipeline workflow info`; the catalog's `hub-data.mjs` puts them on hub.tipeline.com. It's a
label, not a sandbox: nothing is blocked.

**Built:** an automatic update of a hub workflow whose capabilities include one the installed
version doesn't have is held, like a plugin that asks for more (`HubUpdateHeldError` kind
`permissions`, event `permissions_waiting`, `holdIfItCanDoMore` in `HubSyncService`). The
event lists the new capabilities; Desktop's hub updates list and `tipeline hub updates` show
them, and the review dialog installs it. An update with the same capabilities or fewer still
installs by itself.

**Not covered, on purpose for now:** a change inside a capability the workflow already had
(another command for a workflow that already runs programs) installs without a review;
holding every change would end automatic updates. A minor version can still change what a
step does, which is what the organization policy's update setting (`"automatic": "patch"`, or
off) is for.

**Possible later additions:**

- **Secrets:** list the `{{ _env.NAME }}` values a workflow reads, by name, as their own
  capability.
- **Hosts:** show a literal URL's host under "sends data"; a URL from an input or a variable
  stays "any address".
- **Plugin steps:** show the plugin's declared permissions instead of only "Runs add-on code".

### 3. Organization policy

**Built:** `apps/core/src/policy/OrganizationPolicy.ts`. A JSON file only an administrator can
write, read by Core when it's needed and again whenever it changes. Desktop shows it under
**Settings → Organization**, and `tipeline policy` prints it.

**Where:** the standard managed places, so MDM and configuration tools can deploy it:

| OS | Path |
|---|---|
| macOS | `/Library/Application Support/Tipeline/policy.json` |
| Windows | `%ProgramData%\Tipeline\policy.json` |
| Linux | `/etc/tipeline/policy.json` |

On macOS and Linux the file and its folder must belong to root and not be writable by group or
others. Windows keeps access in ACLs, which Core doesn't read yet, so the file is trusted there as
is.

**When the file can't be used** (not valid JSON, an unknown setting, a wrong value, the wrong
owner), Core doesn't ignore it. It applies the strict rules, so a broken deployment closes things
instead of opening them, and says why in the log, in Settings and in `tipeline policy`. The
strict rules are: no hubs, no plugins, no workflows with review capabilities, no automatic
updates, no Assistant.

**What it can set:** each key is optional, and a missing one means no rule.

```json
{
  "hubs": { "allow": ["https://hub.tipeline.com"], "requireSigned": true },
  "plugins": {
    "allow": ["tipeline/*"],
    "deny": ["tipeline/drush"],
    "allowUndeclared": false,
    "allowPrograms": false,
    "maxFiles": "workflow",
    "allowAnyNetwork": false
  },
  "workflows": { "deny": ["programs", "remote"] },
  "updates": { "automatic": false },
  "assistant": { "enabled": false }
}
```

- `hubs.allow`: hub addresses (URLs, or folder paths for folder hubs). `requireSigned`: only
  hubs with a signing key.
- `plugins.allow` / `deny`: plugin keys, with `namespace/*` for a whole hub's plugins.
  `maxFiles`: the widest file access a plugin may declare (`false`, `"workflow"`, `"read"`,
  `"write"`).
- `workflows.deny`: capabilities (the ones Tipeline already shows: `programs`, `remote`,
  `files.write`, `addon`, `network.send`, `files.read`, `script`).
- `updates.automatic: false`: every update waits for review. The first design had a
  `"patch"` level; it was left out for now, because a minor version holding like a major one
  needs its own wording everywhere.
- `assistant.enabled: false`: Core's AI tools refuse, both the MCP endpoint and the Server's
  Assistant.

**Enforced in Core:**

- **Hubs:** adding one, and every install, update and check from one.
- **Plugins:** installing or updating from a hub (by key and declared permissions), and
  turning one on.
- **Workflows:** installing from a hub or a file (hub updates included), checked against
  `workflows.deny`.
- **Every step as it runs:** a step whose capability is denied, or whose plugin isn't allowed,
  fails before it starts. So a workflow saved before the rule changed can't get around it.
- **Automatic updates:** off for every hub when `updates.automatic` is false.
- **Assistant:** the MCP endpoint answers 403, and in-process tool calls and new assistant
  runs are refused.

**Server roles:** Server already limits adding hubs and turning plugins on to admins. New:
`workflows:system_access`, admin only. For everyone else, Server attaches
`limits: { denyCapabilities: ["programs", "remote"] }` to every message it relays.
`apps/core/src/policy/CallerLimits.ts` keeps those limits for everything that message's handler
does, and the workflow save methods in `TaskService` (new, edit, file and hub install, hub
update, reload, restore) refuse a workflow with those capabilities. Editors can still run one
an admin saved.

**Not built yet:** locking individual switches in Desktop. For example, the hub auto-update
toggle still moves, but the policy wins in Core, and Settings → Organization says so.

### 4. Operating-system sandbox and network enforcement

Node's checks are a seat belt. For a boundary that holds against code written to escape it,
each plugin host starts inside the operating system's sandbox, with the same grants. This is
also how network gets enforced (plugin permissions, stage 3): the sandbox blocks every
connection except one to Core, and Core makes the plugin's requests, refusing hosts it didn't
declare. That works on Node 24; routing `fetch` through Core without a sandbox wouldn't,
because a plugin can open its own connection with `node:https`.

**Built for macOS:**

- **The profile:** `apps/core/src/plugin/PluginSandbox.ts` generates a `sandbox-exec` profile
  from the declaration that denies everything by default. Reads are allowed in the system
  libraries, the Node or Electron runtime, the plugin's folder, its temp folder and the files
  the step was granted. Writes in the temp folder and the granted files. `files: "read"` /
  `"write"` open reads or writes everywhere. No program starts, and no network except its
  proxy.
- **The proxy:** `PluginEgressProxy.ts`, one per plugin, on 127.0.0.1. HTTPS goes through as a
  CONNECT tunnel, so the proxy sees the host name, never the traffic. The host's `fetch`,
  `http` and `https` use it through `HTTP_PROXY` / `HTTPS_PROXY` with `NODE_USE_ENV_PROXY`, so
  plugins don't change. A refused host fails the step, and Core adds the reason to the error
  ("… isn't allowed to connect to X: it declared Y"), since the plugin itself only sees "fetch
  failed".
- **Who gets it:** a plugin with a declaration and without `programs: true`. Drush and
  undeclared plugins run with full access, as before, and say so.
- **Checked at start:** `sandboxAvailable()` runs a trial host that must be refused a file
  outside its grants and allowed one inside. If it isn't, hosts run restricted by Node only.
- **Shown:** a plugin's page and `tipeline plugin info` say "Isolated by macOS", "Runs in its
  own restricted process", or "Not isolated".
- **Checked:** every catalog plugin with a declaration loads in the sandbox (22 of 23; Drush
  runs programs). Telegram, Gmail and GitHub reached their real APIs through the proxy (401 for
  fake credentials). Under Electron 41's Node, Electron also needs `mach-task-name`, so the
  profile allows it there. That lets it read basic information about other processes, not
  control them.

**Other operating systems, later:**

| OS | Mechanism | Notes |
|---|---|---|
| Linux | `bubblewrap` (`bwrap`), as Flatpak uses | A dependency of the Linux package; Landlock (in the kernel) covers less |
| Windows | AppContainer, as Chrome and Edge use | Supported by Microsoft; the most work; needs the Windows build |

**Kept replaceable:** everything about the command is in `PluginSandbox.ts`. If Apple removes
`sandbox-exec`, only that file changes. The fallbacks are Apple's virtualization (a small Linux
VM for hosts) or the restricted process alone.

**Later still:** when Core's Node has `--allow-net` (added in Node 25; on or off for the whole
process, no per-host grants), hosts can start without it as well. That covers machines where
the OS sandbox isn't available, with the same proxy for declared hosts.

**Not yet:** the script host (decision 1) doesn't run in the sandbox. QuickJS gives it no
network or files to begin with, so this is a later extra layer.

**Why not `isolated-vm` for plugins:** an isolate has no Node: no `fetch`, `fs`, `Buffer`,
`require` or npm packages, and the library's answer is to write a "shim delegate" in Node for
each. All 23 catalog plugins use `fetch` and 13 import Node modules (`fs`, `path`, `crypto`,
`zlib`, `http`, `child_process`), so Tipeline would have to write and secure its own version
of those APIs, and plugins from other hubs built on Node packages wouldn't run. Its README
warns that leaking its own objects into the isolate is "usually trivial" to turn into an
escape, so the risk moves into that layer.

## Small fixes found while writing this

- The OAuth sign-in listener (`OAuth2Client.ts`, `server.listen(this.port)`) binds to every
  network interface while it waits. Bind it to `127.0.0.1` like the WebSocket and MCP servers.
- `TIPELINE_BIND_HOST` can expose the WebSocket API on the network over plain `ws://`. Say in
  [the WebSocket docs](/internals/websocket) that it needs a TLS proxy in front, or add
  `wss://` support.
- Say in [plugin permissions](/internals/plugin-permissions) and on the Plugins page what
  Node's permission model is and isn't (problem 4 above).

## Not in this design (release and project work)

These are needed for an organization's review too, but they are process, not code design:

- **Desktop releases from CI** (`release.yml` exists, never run): signed, notarized builds
  from a tagged commit, with `actions/attest-build-provenance` on the installers, `npm publish
  --provenance`, and actions pinned to commit SHAs.
- **`SECURITY.md`** in tipeline (there is none), private vulnerability reporting, secret
  scanning and push protection on all three repos, Dependabot and CodeQL in CI.
- **Hub signing key rotation:** a second, offline key listed in `hub-keys.json` and Core's
  `officialHub.ts` ahead of time, and a written procedure for replacing or revoking a key.
- **A public security page:** what's encrypted, how the hub is signed, how plugins and scripts
  are restricted, and what isn't covered yet.
- **Windows builds**, signed (most organizations run Windows; needed for decision 4 there).

## Order of work

1. **Scripts in QuickJS** (decision 1). Smallest change, biggest risk closed: removes vm2 and
   the only way a hub workflow runs code inside Core.
2. **Held workflow updates** (decision 2). Built; summaries already existed.
3. **Organization policy** (decision 3). Built.
4. **OS sandbox with network enforcement** (decision 4). Built for macOS; Linux and Windows
   later.

The small fixes can go in with whichever stage touches the same files.

## Tests

- Scripts: every catalog workflow with a script step gives the same result on QuickJS as on
  vm2; a script can't reach `process`, `require`, files or the network; a hung script and a
  memory-hungry one fail their step and Core stays up.
- Workflow updates (built, `tests/hub/HubUpdateFlow.test.ts`): an automatic update adding
  `runApplication` is held with the new capability listed, and installs on review; one with
  the same capabilities or fewer installs by itself.
- Policy (built, `tests/policy/`, `tests/hub/HubUpdateFlow.test.ts`): parsing and its messages;
  a broken or user-writable file applies the strict rules; hubs off the list are refused for
  installs and checks; plugins by key and permissions; a denied step fails as it runs; with
  automatic updates off, a minor version waits; caller limits refuse a save through every
  await of a handler.
- OS sandbox (built, `tests/plugin/PluginSandbox.test.ts`, skipped off macOS): the profile;
  the proxy's host and port matching; a host can't read outside its grants even through a
  symlink (Node follows symlinks, the sandbox doesn't); a declared host is reached with `fetch`
  and with `http`; an undeclared one fails with the reason; a raw socket gets EPERM.
