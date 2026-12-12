# Moving to node-ipc 14 (plan)

Status: 2026-12-11. Done on branch `chore/property-tests-node-ipc-14` (uncommitted); "What was
done" at the end lists where it differs from this plan. Checked by reading node-ipc 14.0.0's
code and by running node-ipc 12 and 14 against each other.

## The problem

Core, the CLI, Desktop and the Server talk over node-ipc 12. Two reasons to move:

- **The socket lives in the shared `/tmp/`.** Every app finds Core at `/tmp/app.tipeline_core`
  (`TIPELINE_IPC_SOCKET_ROOT` overrides it, which Docker and bare-metal installs do). Any local
  user can create that path first. A fake "Core" listening there would receive the CLI's and
  Desktop's `authenticate` message, which carries the Core token. Core's token check doesn't
  help, because the token is sent to whoever answers.
- **`npm audit`:** node-ipc 12 pulls in `event-pubsub` 5 → `copyfiles` → `glob` 7 (3 moderate
  entries in production). `copyfiles` is a command-line tool that never runs here, so this part
  is housekeeping.

## Is 14.0.0 safe to take?

node-ipc is the package whose maintainer shipped sabotaging code in 10.1.1–10.1.3 (2022). 14.0.0
comes from the same maintainer (sole maintainer since 2020, registry signature present). Its
13 files were read:

- MIT licence, unchanged apart from line endings.
- No `http`/`https`, `fetch`, `child_process`, `eval` or `new Function`, and no file writes. The only
  deletion is the socket file, and it refuses to delete anything that isn't a socket.
- Dependencies drop from about 45 packages to 5: `event-pubsub` 6.1.1, `js-message`, `js-queue`,
  `easy-stack`, `strong-type`.

Pin the exact version (`"node-ipc": "14.0.0"`, not `^14`), so a future release is a deliberate
change that gets the same read.

## What 14 changes, and what that means here

| Change in 14 | Effect on Tipeline | Checked |
|---|---|---|
| Default socket folder is per user (`$XDG_RUNTIME_DIR/node-ipc/` or `$TMPDIR/node-ipc-<uid>/`) | Different processes can compute different folders: the login service (launchd/systemd) only gets `PATH`, `HOME` and `TIPELINE_*` (`serviceEnv` in `packages/utils/src/coreService.ts`), and `launchctl getenv TMPDIR` is empty | Decision 1 |
| Server checks its socket folder: real directory, owned by the current user, mode tightened to `0700` | Fine for `~/.tipeline/ipc/`; Docker (root, `/tmp/tipeline/`) and bare metal (`tipeline` user for Core and Server) pass too | Read in `prepareSocketRoot` |
| `null` and `''` payloads are sent as they are; 12 turned them into `{}` | No effect: every sender wraps its payload (`{ correlationId, payload }`), and Core always sends objects | Scratch test + read every `emit` |
| Servers no longer take socket ids from `data.id` unless `identifyPeer` is set | No effect: nothing reads node-ipc socket ids | `grep` |
| Native ESM; `require('node-ipc').default` for CommonJS; the `.cjs` bundle is gone | Every app imports it as ESM (`import ipc from 'node-ipc'`); Desktop's main is bundled by Vite | Desktop `vite build` in the tests |
| Node 22.13 or later | Node 24 everywhere | — |
| Wire format | 12 and 14 talk to each other: all four pairings exchanged objects, `0`, text, Unicode, a `\f` inside a string, a 200 KB payload, broadcasts, Core's `publish` hook and `off('destroy', '*')` | Scratch test |

So the version mix itself is harmless. Only the socket's *location* matters.

## Decisions

### 1. The socket moves to `~/.tipeline/ipc/`

**What changes:** a new `packages/utils/src/coreSocket.ts` gives the socket root, the
`TIPELINE_IPC_SOCKET_ROOT` value when set, else `~/.tipeline/ipc/`, and the full socket path.
Core (`Server.ts`), the CLI (`CommandService.ts`, `Core.ts`), Desktop (`IpcClient.ts`,
`CoreLauncher.ts`) and the Server (`CoreIpcClient.ts`) all use it, so the two hard-coded
`/tmp/app.tipeline_core` paths go.

**Why not node-ipc's own default:** it depends on `$TMPDIR` / `$XDG_RUNTIME_DIR`, which differ
between a terminal, an app started from the Dock and a login service, so Core and its clients
could disagree. `HOME` is the one location every one of them gets, and `~/.tipeline/` already
holds the pidfile and the database. The folder is created `0700`; node-ipc checks it on start.

**Limits:** a socket path has at most 104 bytes on macOS (108 on Linux). `~/.tipeline/ipc/app.tipeline_core`
is 32 bytes plus the home folder. If it would be too long, Core says so and suggests
`TIPELINE_IPC_SOCKET_ROOT`, rather than failing with node-ipc's error.

### 2. One release of overlap with the old location

After an update, old and new pieces meet in both directions:

- **New Desktop or CLI, old Core still running.** The pidfile says Core runs, but the new path
  has no socket. Desktop would wait for a socket that never comes. The new clients also try
  `/tmp/app.tipeline_core` when the pidfile's Core has no socket at the new path. Desktop's
  existing "the running Core is older than mine" check then restarts it onto the new version.
- **Old CLI (a separate npm install), new Core** (from an updated Desktop). The old CLI only
  knows `/tmp/app.tipeline_core`. For one release, Core also creates the symlink
  `/tmp/app.tipeline_core` → `~/.tipeline/ipc/app.tipeline_core`, only if that path is free or is
  its own earlier symlink. Other users still can't connect, because they can't enter the `0700`
  folder.

Both are removed in the release after (noted in `BACKLOG.md`). With `TIPELINE_IPC_SOCKET_ROOT`
set (Docker, bare metal), nothing moves and none of this applies.

### 3. What stays the same

Socket names (`app.tipeline_core`), the event names and messages, the token check, and
`TIPELINE_IPC_SOCKET_ROOT`. Windows named pipes keep their current name; Windows builds aren't
shipped yet, and the pipe's access rules belong with the Windows sandbox work in `BACKLOG.md`.

## Order of work

On one branch off `dev`:

1. `node-ipc` `14.0.0` (exact) in Core, CLI, Desktop and Server, and `npm ls node-ipc` showing one
   copy. Run the existing IPC tests unchanged first: they set their own socket root, so they test
   14 itself (½ day).
2. `coreSocket.ts` and the six call sites (½ day).
3. The overlap: the client fallback to the old path, and Core's symlink (1 day).
4. Docs: `internals/setup.md` (socket root default), `server/bare-metal.md` and `server/docker.md`
   (unchanged values, one line on the folder check), release notes (½ day).

About 2½ days.

## Tests

Existing tests that open real sockets: `apps/core/tests/engine/IpcTransport.test.ts`, the CLI's
`realConnection`, `statusWait` and `ipcSocketRoot` tests, and Desktop's `ipcClientFirstConnect`
and `ipcClientReconnect`. They must pass unchanged on 14 before step 2.

New:

- `coreSocket`: the default root, the override, the length limit, and the folder created `0700`.
- The fallback: a node-ipc 12 server at the old path (from a small fixture) is found by the new
  client when the pidfile says it's running.
- The symlink: created when free, left alone when the path belongs to something else, an old
  (12) client connects through it, and it's gone when Core stops.
- A fake server squatting at `/tmp/app.tipeline_core` gets nothing from a new client (no
  `authenticate` sent).

By hand, on macOS: Desktop with Core as a login service; a Desktop update with the old Core
running; the npm CLI one version behind; and the Docker compose setup.

## Risks

| Risk | How it's caught |
|---|---|
| Core and a client compute different folders | Everything uses `coreSocket.ts`; the login-service case is tested by hand |
| An updated Desktop hangs waiting for an old Core | The fallback test, and the by-hand update |
| The symlink causes trouble on shared machines | It's only made when the path is free or already ours, and it's removed after one release |
| Docker or bare metal refuse to start on the folder check | Both run as the socket folder's owner; the compose setup is run by hand |
| Another sabotaged node-ipc release | Exact version pin; reading the code is part of any later upgrade |

## Not verified

- Whether launchd gives agents a `TMPDIR` on every macOS version (this design doesn't depend on it).
- Windows: pipe names and permissions aren't covered, as above.
- Linux desktop sessions (`$XDG_RUNTIME_DIR`); the chosen folder doesn't depend on them.

## What was done

- `node-ipc` `14.0.0` (exact) in Core, CLI, Desktop and Server. The existing socket tests
  passed on it unchanged before anything else changed.
- `packages/utils/src/coreSocket.ts` (entry point `@tipeline/utils/coreSocket`) holds the
  location and the overlap. Every app uses it; the two hard-coded `/tmp/app.tipeline_core` paths
  are gone.

**Different from the plan:**

- **The fallback trusts ownership, not the pidfile.** Clients use the old path only when the new
  socket is missing and `/tmp/app.tipeline_core` is a socket file owned by the current user,
  never a link. A socket placed there by another user is never trusted, so the fallback doesn't
  reopen the hole this change closes.
- **Windows** gets the fixed root `/tipeline/` (pipe `\\.\pipe\tipeline-app.tipeline_core`):
  node-ipc 14 makes the pipe name from the path, and a home folder with a drive and backslashes
  wouldn't make a valid one. Not run on Windows.
- **The overlap functions take the old path as a parameter** (default `/tmp/app.tipeline_core`),
  so tests never touch a Core running on the machine.

**Checked:**

- `packages/utils/tests/coreSocket.test.ts` (14 tests, real sockets in temporary folders): the
  default and override, the `0700` folder, the length limit, finding an older Core at the old
  path, ignoring a link squatting there, ignoring it when `TIPELINE_IPC_SOCKET_ROOT` is set,
  the link for old clients, and removing only our own link.
- A node-ipc 12 client reached a node-ipc 14 server through the link, exchanging messages.
- All workspaces' tests pass (Core 3117, Desktop 1522, utils 335, Server 133, CLI 73…);
  Core, CLI and Server build; Desktop's `vite build` and `stage:core` work, and the bundled Core
  has node-ipc 14.0.0 and no `copyfiles`.
- `npm audit`: 30 → 27 entries.

**By hand (macOS, 2026-12-11):**

- New CLI, old Core (0.4, node-ipc 12) still running: found it through the fallback. This first
  hung on `status`, `workflow list` and `schedule list`: they send a `null` payload, which 12
  turned into `{}` and 14 sends as it is, so Core's handler failed on `message.correlationId` and
  never answered. The "Wire format" row above missed it, because node-ipc 12 did this on the
  *sending* side. Fixed with `ipcPayload()` in `coreSocket.ts`: the CLI, Desktop, the Server and
  Core send `{}` for `null`/`undefined`/`''`, and Core applies it to what it receives too.
- Core as a login service (launchd): created `~/.tipeline/ipc/` (`0700`) with its socket, and the
  `/tmp/app.tipeline_core` link.
- CLI 0.4.0 from npm (node-ipc 12) against the new Core: `status`, the lists and a workflow run
  with its live step events, all through the link.
- Docker compose (`apps/server/resources`, its own project): the Server image didn't build, since
  the Server now imports `@tipeline/utils` but never depended on it. Fixed in its
  `package.json` and Dockerfile. Core then accepted the shared volume (tightened to `0700`, no
  `/tmp` link with the override set), the Server's commands reached Core, and both reconnected
  after restarting the Core container over its leftover socket.
- Release: `@tipeline/utils` has a new `coreSocket` entry, so it must go out at 0.5.0 with Core,
  the CLI and the Server.

- Desktop (dev, this branch) with the npm 0.4 Core running: connected to it at the old path and
  ran a workflow; when that Core was replaced by the new one, the open Desktop reconnected on
  its own.

**Not done yet:** Windows.
