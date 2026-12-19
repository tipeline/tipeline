# Publishing to a Hub

A hub is a folder (or a website serving one) with a `hub.json` catalog and the files it
lists. To publish, add the file and a catalog entry.

## Layout

```
my-hub/
├── hub.json
├── tasks/
│   └── hello-world.yml
├── apps/
│   └── simple-dashboard.yml
├── plugins/
│   └── hub-greeting.zip
└── images/
    └── hello-world.png
```

For a remote hub, serve the same folder over HTTPS: Tipeline reads `<url>/hub.json` and
resolves every `file` and `image` against `<url>`. A GitHub repo works the same way:
commit the folder and add the repo's link as the hub (see [A GitHub repo as a hub](/hub#a-github-repo-as-a-hub)).

## `hub.json`

```json
{
  "updatedAt": "2026-10-01T00:00:00Z",
  "namespace": "acme",
  "items": [
    {
      "type": "task",
      "identifier": "hello-world",
      "name": "Hello World",
      "description": "A minimal example workflow.",
      "author": "Tipeline Hub",
      "version": "1.0.1",
      "updatedAt": "2026-09-27T00:00:00Z",
      "file": "tasks/hello-world.yml",
      "checksum": "sha256:3b1f…",
      "image": "images/hello-world.png"
    },
    {
      "type": "plugin",
      "identifier": "hub-greeting",
      "name": "Hub Greeting Plugin",
      "version": "1.0.0",
      "file": "plugins/hub-greeting.zip",
      "checksum": "sha256:9f2c…",
      "group": "hubGreeting"
    }
  ]
}
```

`namespace` (optional, top level) names your hub's plugins in Tipeline: with `acme`, a
plugin whose group is `gmail` is installed as `acme/gmail`, next to Tipeline Hub's
`tipeline/gmail` if people have that too. Lowercase letters and digits, 2 to 32 characters;
`tipeline` and `local` are reserved. Without it, Tipeline makes one from the name people
give your hub, so declare it if your hub has plugins: then it's the same on every machine.
Workflows on your hub can keep saying `gmail`: installed from your hub, that means your
`gmail` when it's installed (else Tipeline Hub's). To name one exactly, write the key:
`group: tipeline/gmail`.

| Field | Required | Meaning |
|-------|:--------:|---------|
| `type` | ✓ | `task` (a workflow), `app` or `plugin` |
| `identifier` | ✓ | Unique id within the hub. Installs and updates are matched on it. |
| `name` | ✓ | Shown in the Hub browser |
| `version` | ✓ | Semver `x.y.z`. **This is what update checks compare**. See below. |
| `file` | ✓ | Path to the item, relative to the hub |
| `checksum` | ✓ | `sha256:<hex>` of the item's file. Tipeline checks it before installing. See [Checksums](#checksums). |
| `description`, `author`, `updatedAt` | | Shown in the Hub browser. Cards show the start of `description`, and the detail drawer shows all of it as Markdown. |
| `image` | | Thumbnail: a path in the hub, or a URL |
| `group` | plugins | The action group the plugin provides. Lets the assistant find the plugin a workflow needs. |
| `permissions` | plugins | What the plugin declares in its `package.json` (`tipeline.permissions`, see [Permissions](/hub/plugins#permissions)); `null` when it declares nothing. Shown before install. Tipeline refuses a package that declares something else. |
| `featured` | | A position number (`1` first) or `true` to promote the item. Numbered items come in that order, then the `true` ones in catalog order. Promoted items come first in **Suggested from the Hub** on Home, even when the user already has them, and get a **Featured** label in the Hub browser. Home shows four, so the first four are what a new user sees. |

### Workflows and apps

`file` points to the workflow or app YAML, as exported from Tipeline (**Export** on its page,
or `tipeline workflow export <id>`).

An app that uses workflows from the same hub refers to them by catalog id instead of a
local identifier, so installing the app installs them too:

```yaml
workflows:
  orders: { hub: list-orders }
```

See [Shipping workflows with an app](/apps#shipping-workflows-with-an-app).

### Workflows that call workflows

A workflow on a hub can run another workflow from the **same hub** as a step. Name it by its
catalog id with `hub:`, not by `identifier` (that's random per computer) or `path`:

```yaml
- group: subtask
  name: exec
  params:
    hub: drupal-health-summary
    props:
      site: '{{ site }}'
    outputs:
      summary: summary   # parent ← child
```

- Installing the workflow installs the ones it names, or reuses the copies already installed
  from your hub. A hub workflow that calls another by `identifier` or `path` isn't installed:
  those only exist on your computer.
- Same hub only. A value with `:` or `/` (another hub) is refused.
- There is one copy of each workflow, always the latest: no version ranges. **Export** keeps
  `hub:` and leaves out the local identifier, so an exported file is ready to publish.
- To test from disk, install the workflows it names from your hub first (a
  [local-folder hub](#layout) works). A file with `hub:` then installs against them.

**What Tipeline checks.** The names a caller uses are the contract: the `props` it sets must
be public or protected inputs of the other workflow, and the `outputs` it reads must not be
private. An update that drops or renames one of them, or adds a required input with no
default, is held for every user who has a workflow or app relying on it (see
[Workflow updates that would break what uses them](/hub#workflow-updates-that-would-break-what-uses-them)).

**What Tipeline can't check.** An output that keeps its name but starts returning something
else (other units, another shape, a list where there was one item) looks the same. When you
change what an input or output means, publish the workflow under a **new catalog id**
(`drupal-health-summary-2`) and move your workflows to it. People's installed workflows keep
the old one until they update to versions that use the new one.

**Alerts and notifications.** A workflow run as a step raises its own alerts. A caller that
wants to decide for itself sets `muteAlerts: true` on the step: the other workflow (and what it
runs) raises and resolves nothing, and its run lists what it would have raised. Core can't tell
a notification email from a workflow whose job is sending email, so a workflow that notifies
should take a boolean input, by convention `notify` (default `true`), and wrap its email steps
in a condition on it. Callers pass `notify: false`.

### Plugins

`file` points to a **zip** of the plugin folder: `index.mjs` (or `index.js`) at its root,
and a `package.json` plus `package-lock.json` if it has dependencies. Tipeline extracts it to
`~/.tipeline/plugins/hubs/<hub id>/<identifier>` and, when it lists dependencies, runs
`npm ci --ignore-scripts` there; without a lockfile the install is refused. Each hub gets its own folder, so two hubs can use the same identifier.
See [Writing a plugin](/hub/plugins#writing-a-plugin) and [Packages](/hub/plugins#packages).

The plugin's `group` is the first part of its action names (`greeting.say`). In Tipeline
it's installed as `<your namespace>/<group>`, so another hub's plugin with the same group
installs next to it; only two plugins on the *same* hub with the same group clash, and the
second is refused. Add `group` to the catalog item so workflows that need it can find it on
your hub, and so a clash is refused before anything is downloaded. A group can't contain `/`.

### Checksums

Every item needs a `checksum`, on every kind of hub: a website, a GitHub repo or a local
folder. It lets Tipeline confirm that the file it fetched is the one you published. It is the
SHA-256 of the file's bytes, written as `sha256:` followed by the hex digest:

```json
"checksum": "sha256:9f2c4e…"
```

Compute it on the exact file you publish:

```bash
shasum -a 256 plugins/hub-greeting.zip   # macOS
sha256sum plugins/hub-greeting.zip       # Linux
```

Tipeline checks the file after it is fetched and before anything is installed: before a
workflow or app is read, and before a plugin zip is extracted or its packages are installed. This
applies to updates as well as first installs, from remote and local folder hubs alike.

- **Matches**: the install goes ahead.
- **Doesn't match**: nothing is installed. A downloaded file is deleted, and the error
  names the item, the hub, and the expected and actual hashes. On an update, the installed
  copy stays as it was and the item is marked with a sync error.
- **Not `sha256:<hex>`**: refused with an error. No other algorithm is supported.
- **Missing or empty**: refused with an error, and nothing is downloaded or installed. The
  item still shows in the Hub browser, but it can't be installed, updated or opened in the
  detail drawer until the hub adds a checksum.

### Signatures

A checksum proves the file matches the catalog, but both come from the hub: whoever can
change the hub can change both. So everything on **Tipeline Hub** is also signed with
Tipeline's release key, which never lives on the hub's hosting, and Tipeline ships with the
matching public key. A taken-over hub still can't hand out code Tipeline accepts.

```json
"signature": "ed25519:65b60673d6ed884b:qQpwk4osdE7s…"
```

The signature covers the item's `type`, `identifier`, `version` and `checksum`, so a signed
file can't be served under another name or version either. Tipeline checks it before
downloading anything:

- **Tipeline Hub** (or any hub at `https://hub.tipeline.com`): every item must be signed by a
  key this version of Tipeline trusts. An unsigned item, an unknown key or a signature that
  doesn't match is refused, and nothing is downloaded or installed.
- **A hub you gave signing keys** (see [Signing your own hub](#signing-your-own-hub)): every
  item must be signed by one of *those* keys, checked the same way.
- **Other hubs** don't need signatures. An item signed with Tipeline's key is still
  checked, and refused if the signature doesn't match.

### Signing your own hub

A team hub on GitHub is protected by who can write to the repo. Anyone who gets that access
(a stolen account, a leaked token, a bad CI step) can change a plugin and its checksum
together. Signing closes that gap: Tipeline then installs only what your key signed, and the
key never lives in the repo.

1. **Create a key**, once, on the computer of whoever publishes:

   ```bash
   tipeline hub keygen
   ```

   It asks for a passphrase (12+ characters; a password manager's generator is ideal) and
   writes the key, encrypted with it, to `~/.tipeline-signing/hub-signing-key.json`
   (`--out <file>` for another place). It prints the **public key**. Keep the key file and
   the passphrase apart (an encrypted USB drive and a password manager): without both you
   can't sign, and someone with both can sign as you.

2. **Sign** after each change to the hub, in its folder or a checkout of its repo:

   ```bash
   tipeline hub sign ./tipeline-hub
   git -C tipeline-hub commit -am "Sign" && git -C tipeline-hub push
   ```

   It signs every item whose file matches its checksum, and lists (and fails on) any that
   doesn't, so a file changed behind the checksum never gets a signature. `--dry-run`
   shows what it would sign. In CI, set `TIPELINE_SIGNING_PASSPHRASE` and
   `TIPELINE_SIGNING_KEY` (the key file's path) instead of typing; this keeps the key in
   CI's secrets, so it's only as safe as they are.

3. **Give everyone the public key.** It isn't secret. Paste it under **Signing keys** in
   the hub's settings (**Settings → Hubs**, pencil button), or add the hub with it:

   ```bash
   tipeline hub add acme remote https://github.com/acme/tipeline-hub --token github_pat_… --key <public key>
   tipeline hub keys <hub id> <public key>     # an existing hub; no key = stop requiring signatures
   ```

   With [Tipeline Server](/server), add the key once on the Server's hub.

4. **Check it** the way Tipeline will, for example in the hub repo's CI:

   ```bash
   tipeline hub verify ./tipeline-hub --key <public key>
   ```

**Changing keys:** create a new key, add its public key next to the old one on everyone's
hub (a hub accepts any of its keys), sign with the new key, then remove the old one. If a
key leaks, remove it from the hub's settings right away and re-sign with a new one.

## Versioning

Workflows and apps carry a `version` in `major.minor.patch` form (e.g. `1.4.2`): no `v`
prefix and no pre-release tags. A new workflow starts at `1.0.0`. Nothing forces you to bump
it correctly, so follow this convention to keep versions meaningful, especially for hub
auto-updates.

Ask *what depends on this workflow's current shape?* A schedule, an app, a sub-workflow
step in another workflow, or someone else's install from your hub.

| Bump | When | Examples |
|------|------|----------|
| **Patch** `1.0.0 → 1.0.1` | Internal fix, same contract | Fixing a step's parameters, wording, a timeout or retry count |
| **Minor** `1.0.0 → 1.1.0` | Additive, backward compatible | A new optional input with a default, a new step that doesn't change existing outputs, a new page in an app |
| **Major** `1.0.0 → 2.0.0` | The contract changed | Removing or renaming an input or output, changing a variable's type, changing what the workflow does in a way callers must adapt to |

Apps follow the same rules, with their pages and variables playing the role of a workflow's
steps and variables. A plugin's version is whatever its `index.mjs` exports, with no format
enforced.

A major bump is never installed automatically: each user reviews it first. Minor and patch
bumps install on their own, so don't use them for a change that breaks something.

For a plugin, removing an action, renaming its group, adding a required setting, removing a
setting, changing a setting's type or changing an action's declared `returns` type is a major
change. Tipeline checks each user's saved workflows against a new plugin version before
installing it and holds it back if steps would break, whatever its version, but that only
stops the damage: the users still have to fix their workflows.

Versions only go forward. To undo a bad release, publish the old content under a **higher**
version. Listing a lower version installs nothing, and a file older than the user's copy is
refused, so people who already updated would stay on the bad release.

## Publishing an update

Update checks compare the installed copy's version with the **catalog entry's**
`version` in `hub.json`. They never open the file itself; that would mean downloading every
file on every check. So publishing a change takes three edits:

1. Bump `version` inside the workflow or app file. This becomes the installed version.
2. Bump the matching item's `version` in `hub.json` to the same value. This is what makes
   the update visible.
3. Recompute the item's `checksum` for the new file. A stale checksum makes the update fail
   its check, and nothing is installed.

Forget step 2 and nothing happens: no error, the change just isn't detected. The top-level
`updatedAt` isn't used for this either.

Forget step 1 and the update is refused: the hub promises a newer version but the file doesn't
have it, so users see a sync error and keep their copy until you fix the file.

For a plugin, keep `version` in `package.json` the same as the one `index.mjs` exports. Tipeline
reads `package.json` first, so it can refuse an older or major version before any of the
package's code runs. A plugin without a `package.json` is checked once it has been loaded.

To see an update without waiting for the next check, open the **Plugins** page (or click
**Check for updates** there), click **Check now** in **Settings → Hubs**, or run
`tipeline hub check <hubId>`.

## Example: a hub on GitHub

A GitHub repo is a simple way to share a hub with a team: commits keep the history, pull
requests review changes, and GitHub decides who can read it.

### 1. Create the repo

1. On GitHub, click **New repository**. Pick the owner (your account or your
   organization), give it a name such as `tipeline-hub`, and choose **Public** or
   **Private**. Leave *Add a README* unchecked so the first push isn't rejected.
2. On your computer, make a folder with the [layout](#layout) above: a `hub.json`
   and the files it lists. To start, export a workflow from Tipeline (**Export** on its
   page) into `tasks/`, and give it a `hub.json` entry:

   ```json
   {
     "items": [
       {
         "type": "task",
         "identifier": "hello-world",
         "name": "Hello World",
         "version": "1.0.0",
         "file": "tasks/hello-world.yml",
         "checksum": "sha256:<hex>"
       }
     ]
   }
   ```

   Replace `<hex>` with the output of `shasum -a 256 tasks/hello-world.yml` (see
   [Checksums](#checksums)). Without it, the workflow can't be installed.

3. Add a `.gitattributes` file containing `* -text`. Git then stores every file exactly as
   it is, so line-ending changes on Windows can't break a [checksum](#checksums).
4. Push it:

   ```bash
   cd tipeline-hub
   git init -b main
   git add -A
   git commit -m "First hub items"
   git remote add origin git@github.com:acme/tipeline-hub.git
   git push -u origin main
   ```

   Push over SSH (`git@github.com:…`). GitHub doesn't accept account passwords for
   `https://` pushes.

### 2. Add it in Tipeline

**Settings → Hubs → Add Hub**, type **Remote (URL)**, target
`https://github.com/acme/tipeline-hub`. A public repo needs nothing else: open **Hub** in
the sidebar and its items are there. See [A GitHub repo as a hub](/hub#a-github-repo-as-a-hub)
for branches and folders.

### 3. Create a token (private repos)

A private repo needs an access token that can read it:

1. On GitHub, click your profile picture → **Settings** → **Developer settings** →
   **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
2. **Token name:** e.g. `Tipeline hub`. **Expiration:** as long as your organization
   allows. Tipeline can't read the hub once the token expires.
3. **Resource owner:** the account or organization that owns the repo.
4. **Repository access:** **Only select repositories**, and pick the hub repo.
5. **Permissions → Repository permissions → Contents:** **Read-only**. Nothing else is
   needed. GitHub adds *Metadata: Read-only* by itself.
6. Click **Generate token** and copy it. GitHub shows it only once.

Paste it into the hub's **Access token** field when you add it, or later with the pencil
button in **Settings → Hubs**. From the terminal:

```bash
tipeline hub add acme remote https://github.com/acme/tipeline-hub --token github_pat_…
```

If the repo belongs to an organization, an owner may have to allow fine-grained tokens
(organization **Settings → Personal access tokens**), and approve yours under **Pending
requests** before it works. Until then, the hub fails with a 404.

### Sharing with a team

A token is a plain string: everyone who pastes it can read the repo. Pick one of:

- **[Tipeline Server](/server)**: add the hub once on the Server's Core. People install
  through the Server and never see the token.
- **One shared token from a bot account**: create a GitHub user such as
  `acme-hub-reader` with read access to the repo, and make the token from that account.
  It keeps working when people leave, and only gives read access to this one repo. Replace
  it before it expires; everyone then pastes the new one.
- **A token per person**: each member makes their own. Access then follows the
  organization: removing someone cuts them off.
- **A public repo**: no token at all, when nothing in the hub is confidential.

Each computer stores its token in its own Tipeline database, so treat the token as
read-only access to the hub that anyone with access to that computer could see.
