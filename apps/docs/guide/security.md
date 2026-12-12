# Security

Tipeline runs automations on your computer and your servers, with your accounts. This page is
for the people who decide whether that's safe: what Tipeline protects, how, and what it doesn't
cover yet. Everything here is in the [source code](https://github.com/tipeline/tipeline), and
each section links to the details.

## In short

| Risk | What Tipeline does |
|---|---|
| A plugin does more than it says | Plugins declare what they need. On macOS each one runs in the system's sandbox: it can only reach its own files, the files a step gives it, and the internet addresses it declared. |
| Someone tampers with an item on a hub | Every item from Tipeline Hub is signed and checksummed. Tipeline refuses one that doesn't match. |
| An update quietly does more | A plugin update that asks for more, or a workflow update that can do more, waits for your review, even with automatic updates on. |
| A workflow's script reaches your computer | Scripts run in a separate JavaScript engine, in a locked process, with no access to files, programs or settings. |
| People install whatever they want | An administrator sets one policy for every computer: allowed hubs and plugins, what workflows may do, updates, the Assistant. |
| Secrets leak from the database | Credentials you enter in Settings are always encrypted, and so is any variable you mark as secret. |
| The app itself was tampered with | Mac installers are signed with Tipeline's Developer ID and notarized by Apple. |

## Plugins

Plugins are where most of the risk is: they are code from someone else, running with your
accounts. Tipeline treats them that way.

- **They say what they need before you install them.** Each plugin declares the internet
  addresses it connects to, whether it reads or writes files, and whether it runs programs.
  You see this on the hub, in the install dialog, on the Plugins page and when turning one on.
  One that declares nothing shows as **Not declared: full access**.
- **No code runs until you turn it on.** Installing reads the declaration as data; nothing in
  the plugin runs.
- **Each turned-on plugin runs in its own process**, never inside Tipeline, started with only
  what it declared. It can't open files it wasn't given or start programs it didn't declare, and
  it doesn't get Tipeline's environment variables or memory. A crash fails only its own step.
- **On macOS, the operating system enforces it too.** The plugin's process runs in Apple's
  sandbox with a profile built from its declaration. Code written to get around Tipeline's own
  checks still can't read your files. Its only way to the internet is a proxy in Tipeline that
  lets through the addresses it declared; anything else fails the step and says which address
  was refused. The plugin's page says **Isolated by macOS**.
- **Updates that ask for more wait for you.** A new version that wants another address, more
  file access or programs isn't installed by itself, and the review says what it adds.

Plugins that run programs, like Drush, can't be sandboxed in a useful way: the programs they
start need your full access. Tipeline says so ("Not isolated: it runs with full access"), and an
organization can refuse them.

Details: [plugin permissions](/hub/plugins#permissions).

## Hubs

- **Signed items.** Everything on Tipeline Hub is signed with Tipeline's release key, and Tipeline
  checks the signature and a SHA-256 checksum of every download before using it. A hub you add can
  have its own signing keys.
- **No install scripts.** A plugin's npm dependencies install from its lockfile with scripts
  turned off.
- **Each hub's plugins stay apart.** Plugins are named by hub (`tipeline/gmail`), so another hub
  can't replace one you installed from Tipeline Hub.

## Workflows

- **You see what a workflow can do before installing it:** run programs, connect to servers and
  databases, change or read files, send data, run add-on code or scripts. Tipeline works this
  out from its steps, so a workflow can't hide it.
- **Updates that can do more wait for you.** An automatic update that adds one of those (say, a
  step that runs a program) waits for your review.
- **Scripts are sandboxed.** A Run Script step runs in QuickJS, a separate JavaScript engine
  compiled to WebAssembly, inside its own locked process. It has no access to files, programs,
  the network or Tipeline's settings, and it stops after 30 seconds or 256 MB of memory.

## Organization policy

One file, written by an administrator and deployed with your device management tools, applies to
every Desktop, CLI and Server on a computer. It can allow only certain hubs (and only signed
ones), only certain plugins (or none that run programs or don't declare their permissions),
forbid what workflows may do, hold every update for review, and turn off the Assistant and AI
tools. People can see the rules in **Settings → Organization** but can't change them. A file
that's broken or that users could edit applies the strict rules instead of being ignored.

Tipeline checks the policy when hubs are added or browsed, when anything is installed or turned
on, and on every step as it runs, so a workflow saved before a rule changed can't get around it.

Details: [organization policy](/guide/organization-policy).

## Your data and secrets

- **Everything stays on your computer.** Workflows, runs and secrets are in Tipeline's own
  database on your machine; nothing is sent to Tipeline.
- **Credentials are always encrypted.** What you enter in Tipeline's own settings (the
  Assistant's API keys, a hub's access token, a remote workspace's token) is stored encrypted,
  with AES-256-GCM.
- **Your variables are encrypted when you mark them as secret.** Turn on **Secret** for a global
  variable or a workflow variable that holds a password, API key or token: Tipeline then stores
  it encrypted, finished runs don't keep it, and exports leave it out. A
  variable that isn't marked secret is stored as plain text, like any other value.
- **The key is in its own file**, beside the database, so a copy of the database alone doesn't
  reveal any of them.
- **Tipeline listens only on your own computer** (127.0.0.1), and its API needs a token.

## Tipeline Server

- **Roles:** viewers can only look; editors can create, edit and run, but only admins can save
  workflows that run programs or connect to servers and databases; admins manage users, hubs,
  plugins and settings. See [roles](/server/#roles).
- **Two-factor sign-in** for Server accounts.
- **Audit log:** sign-ins (failed ones too), two-factor changes, approvals, user and role changes,
  API tokens, webhooks and cancelled runs are recorded.
- **API tokens** can be limited to less than their owner's role.

## How Tipeline itself is built and shipped

- **Open source** under Apache 2.0: anyone can read every line.
- **Signed commits:** the main branch only takes pull requests, and every commit must be signed.
- **Scanning:** GitHub's secret scanning and push protection are on for every repository, and
  CodeQL checks the code.
- **Signed app:** Mac installers are signed with Tipeline's Developer ID and notarized by Apple,
  so macOS verifies them before opening them, and updates install only when they're signed too.
- **Verifiable releases:** releases on GitHub are immutable once published (their files and tag
  can't change), and GitHub attaches an attestation you can check with
  `gh release verify <tag> --repo tipeline/tipeline`. Releases up to 0.5.0 instead carry a
  Sigstore signature next to each file (`<file>.sigstore.json`); see `.github/workflows/sign-release.yml`
  for the command that verifies one.

## What isn't covered yet

We'd rather you know:

- **Windows and Linux** don't have the operating system sandbox yet. Plugins still run in their
  own restricted process with files and programs enforced, but internet access is declared, not
  enforced, and Node's own checks are a safety net rather than a wall against code written to
  escape them.
- **Plugins that run programs** have full access on every system, and say so.
- **Inside a capability**, a workflow update can still change what it does (another command in a
  workflow that already runs programs) without a review. An organization can hold every update.
- **On Windows**, Tipeline doesn't yet check who can edit the policy file; protect its folder with
  your usual tools.
- **No independent audit** of Tipeline has been done yet.

## Reporting a security problem

Please report it privately through GitHub's
[private vulnerability reporting](https://github.com/tipeline/tipeline/security/advisories/new),
not in a public issue.
