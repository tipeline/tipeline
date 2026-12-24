# Hubs

A **hub** is a catalog of workflows, apps and plugins you can install with one click. A hub
can be a website, or just a folder (on your computer or a shared drive), so a team can
share its own workflows without publishing them anywhere.

## The Tipeline Hub

[**Tipeline Hub**](https://hub.tipeline.com) is the official catalog. Use it to add what
Tipeline doesn't ship with: plugins that add new action groups, and ready-made workflows
you can run as they are or change.

Some of what's on it:

| Kind | Examples |
|------|----------|
| **Plugins** | [Drupal](https://hub.tipeline.com/plugin/drupal) (JSON:API content), [Drush](https://hub.tipeline.com/plugin/drush), [Gmail](https://hub.tipeline.com/plugin/gmail), Google Drive, Google Docs |
| **Workflows** | [Drupal database backup](https://hub.tipeline.com/workflow/drupal-database-backup), [files backup](https://hub.tipeline.com/workflow/drupal-files-backup), [restore a backup](https://hub.tipeline.com/workflow/drupal-restore-backup), [daily health summary](https://hub.tipeline.com/workflow/drupal-health-summary), [one-time login link by email](https://hub.tipeline.com/workflow/drupal-login-link) |

[Browse everything](https://hub.tipeline.com/browse), or filter by
[workflows](https://hub.tipeline.com/browse?type=task) and
[plugins](https://hub.tipeline.com/browse?type=plugin). Each item's page shows its source,
what it needs and what it can access, so you can check it before you install.

### Two ways to browse

- **On the web** at [hub.tipeline.com](https://hub.tipeline.com): search, tags and a page for
  every item. Nothing installs from the website; use it to find what you need.
- **In Tipeline**: open **Hub** in the Desktop sidebar, or run
  `tipeline hub catalog tipeline-hub`. This is where you install (see [Installing](#installing)).

### It's already set up

Every Tipeline starts with Tipeline Hub as a hub. It's built in, like the Local workspace:
you can't edit or remove it, but you can switch it off in **Settings → Hubs** (or
`tipeline hub disable tipeline-hub`), for example on a machine that should only install from
your team's own hub. It stays off until you switch it back on.

### When to look on the Hub

- **An action you need isn't built in.** Look for a [plugin](/hub/plugins): it adds a new
  action group (`drupal.createContent`, `gmail.sendEmail`, …) that you use like any other step.
- **Someone has probably done it already.** Backups, health checks and other common jobs
  are on the Hub as workflows. Install one, then open it in the builder to see how it works
  or to change it.
- **You asked the [assistant](/assistant) for something nothing installed can do.** It
  searches the Hub too, and offers to install the workflow and the plugin it needs.

Installed items keep a link to the Hub, so you get their [updates](#updates).

## Adding a hub

**Settings → Hubs → Add Hub**, then pick a type:

| Type | Target | Catalog read from |
|------|--------|-------------------|
| **Remote (URL)** | `https://hub.example.com` | `https://hub.example.com/hub.json` |
| **Remote (URL)** | `https://github.com/owner/repo` | `hub.json` at the root of the repo's default branch |
| **Local folder** | `/path/to/shared/hub-folder` | `/path/to/shared/hub-folder/hub.json` |

From the terminal:

```bash
tipeline hub add team local_folder /Volumes/shared/tipeline-hub
tipeline hub add public remote https://hub.example.com
tipeline hub add ours remote https://github.com/acme/tipeline-hub --token <token>
tipeline hub list
```

Turn a hub off without removing it with its switch in **Settings → Hubs** (or `tipeline hub disable <id>`). Removing a
hub doesn't uninstall anything installed from it; Tipeline just stops checking it for
updates.

### A GitHub repo as a hub

Any GitHub repo holding the [hub layout](/hub/publishing#layout) can be a hub: paste the
repo's link as the target. Tipeline reads the files from `raw.githubusercontent.com`:

| Target | Read from |
|--------|-----------|
| `https://github.com/owner/repo` | the default branch |
| `https://github.com/owner/repo/tree/v2` | the `v2` branch or tag |
| `https://github.com/owner/repo/tree/main/hub` | the `hub` folder of `main` |

A branch name with a `/` in it needs the raw address instead, e.g.
`https://raw.githubusercontent.com/owner/repo/release/2.0`.

GitHub caches raw files for a few minutes, so a push can take that long to show up.

For a walkthrough, from creating the repo to sharing a token with a team, see
[Example: a hub on GitHub](/hub/publishing#example-a-hub-on-github).

### Private hubs

A remote hub can have an **access token**: Tipeline sends it as
`Authorization: Bearer <token>` with every request to the hub's own address. It's never
sent to other sites a catalog links to.

- **Private GitHub repo**: a [fine-grained personal access token](https://github.com/settings/personal-access-tokens)
  with read access to the repo's **Contents**.
- **Your own site**: any token the site accepts as a Bearer token.

Add the token when you add the hub, or later with the pencil button on the hub in
**Settings → Hubs** (or `tipeline hub token <id> [token]`; leave out the token to remove
it). The token stays in Core: Desktop, the CLI and Tipeline Server only see that one is
saved.

A team hub can also be **signed**: give it the team's public signing key, and Tipeline
installs only items signed with it. See [Signing your own hub](/hub/publishing#signing-your-own-hub).

### Plugin namespaces

Every hub has a **namespace** that names its plugins: Tipeline Hub's is `tipeline`, so its
Gmail plugin is `tipeline/gmail`. That's what lets two hubs each have a `gmail` plugin
without them ever being confused. You see it next to the hub's name in **Settings → Hubs**,
and in `tipeline hub list`.

- A hub can declare its own in its `hub.json` (`"namespace": "acme"`, see
  [Publishing](/hub/publishing#hub-json)). Otherwise Tipeline makes one from the hub's name
  ("Local Hub #1" → `localhub1`). You can set it yourself when adding the hub
  (`tipeline hub add … --namespace acme`, or the form), or later in its settings, until a
  plugin has been installed from it: after that, installed plugins and the workflows using
  them are named with it, so it's fixed.
- `tipeline` belongs to Tipeline Hub and `local` to plugins you add by hand; no other hub
  can use them. Two hubs can't have the same namespace, and a new hub can't take the
  namespace of plugins still installed from a hub you removed.

## Installing

Open **Hub** in the sidebar to browse every enabled hub's catalog, and click **Install**.

Click **Details** on a card to see the item in full before installing it. The drawer shows the whole
description, and what Tipeline read from the item's file:

- **Workflows**: what they ask for, what they return, how many steps they have, plugins
  they need, the workflows they use from the same hub, and what they can access.
- **Apps**: their pages, the workflows they install, and what those workflows can access
  together.
- **Plugins**: their action group, license, the npm packages they install and the files in
  the package. The package is only listed, so none of its code runs.

Reading the file installs nothing. The drawer has its own **Install** button.

Once an item is installed, its card and drawer show **✓ Open** in place of **Install**, and
the message that says it's installed has an **Open** button too. **Open** goes to the
workflow's Overview, the app, or the plugin's page.

- **Workflows** are installed like any other and keep a link to their hub. If a workflow
  uses a plugin that isn't installed or is turned off, Tipeline lists it first, with a
  button: **Install and turn on** (when one of your hubs has it) or **Turn on**. Clicking
  it lets that plugin's code run; once nothing is missing, the install carries on.

  **Which plugin a workflow uses.** Two hubs can each publish a `gmail` plugin, and both
  can be installed: each plugin is named by where it came from plus its group, like
  `tipeline/gmail` (Tipeline Hub) or `acme/gmail` (a hub whose namespace is `acme`; see
  [Plugin namespaces](#plugin-namespaces)). A workflow file usually says just `gmail`. When it's
  installed, Tipeline pins each step to one installed plugin: the workflow's own hub's,
  else Tipeline Hub's, else the only one installed, looking at the plugins that are turned on
  before those that are off. The install dialog lists the plugins it
  will use and where each came from. When none is installed, it lists every hub that offers
  one (version, author, and whether that hub signs its items) and you pick; when several
  are installed and none comes first, you pick which. The workflow keeps using that exact
  plugin, through updates too, until you change it.
  **Workflows that use other workflows.** A hub workflow can run other workflows from the
  same hub as steps (see [Workflows that call workflows](/hub/publishing#workflows-that-call-workflows)).
  Installing it brings them along, and the install dialog lists each one:

  - **Installed with it**: not installed yet, so it's installed too, with the same plugin
    and signature checks. What it can access is part of what the dialog shows.
  - **Already installed from this hub**: that copy is used. There's only ever one copy of
    each hub workflow, shared by everything that uses it.
  - **Your installed copy, linked to this hub**: you installed the same workflow from a
    file and haven't changed it. Instead of a second copy, that one is linked to the hub and
    updates from there from now on. Tick **Install separate copies** to get a copy of its own
    instead (`--separate-copies` in the CLI).

  If a workflow it uses is installed but doesn't take an input (or return an output) the new
  workflow needs, Tipeline updates it from the hub first. If even the hub's version doesn't
  have it, nothing is installed and the message names the workflow and the missing names.
  A workflow that would end up calling itself isn't installed either.
- **Apps** install the workflows they use from the same hub too (or reuse them if they're
  already installed, or link an identical copy you installed from a file). Each workflow
  must take the inputs and return the outputs the app's runnables use, checked the same way.
- **Plugins** are downloaded into `~/.tipeline/plugins/hubs/<hub id>/`, and Tipeline installs their npm
  packages (`npm ci`, from their lockfile) when they list any (see [Packages](/hub/plugins#packages)). That runs code
  from the hub, so Tipeline asks first: only continue if you trust the hub. A new plugin starts **turned off**. Turn it on in **Plugins**.
  It's installed as `<hub namespace>/<group>`, so another hub's plugin with the same group
  installs next to it. Plugins installed from a hub by an earlier release are moved into
  their hub's folder when Core starts.

```bash
tipeline hub catalog <hubId>
tipeline hub install workflow <hubId> <itemIdentifier>
tipeline hub install app <hubId> <itemIdentifier>
tipeline hub install plugin <hubId> <itemIdentifier>
```

The [assistant](/assistant) also searches your enabled hubs, and offers to install a
workflow (and to install and turn on the plugin it needs) when that's what fits your
request.

## Updates

Tipeline checks every enabled hub **once an hour**. To change how often, pick a choice under
**Check for updates** in **Settings → Hubs**: every 15 minutes, every hour, every 6 hours, once a
day, or only when you check.

To check now:

- Open **Plugins**, or a plugin's page. Tipeline checks the hubs your plugins came from (at most
  once a minute), and the header's **Check for updates** button checks again whenever you click it.
- Click **Check now** on the hub's card in **Settings → Hubs**.
- Run `tipeline hub check [hubId]`.

When a plugin updates, Tipeline reloads its actions in the open window: the workflow builder
shows the new fields and descriptions without restarting the app.

Each check compares your installed version with the one the hub lists:

| The hub lists | What happens |
|---|---|
| A newer **patch or minor** version | Installed automatically if **Auto-update** is on for the item and **Install updates automatically** is on for its hub. If either is off, it's flagged for you to install. |
| A newer **major** version | Never installed on its own, even with Auto-update on. It waits for you to review it. |
| An **older** version | Never installed. It's flagged so you know the hub went backwards. |

Tipeline also reads the version inside the downloaded file, because a hub can list one version
and serve another. A file older than your copy, or with the same version as your copy, isn't
installed. A file that turns out to be a major version waits for you, whatever the catalog said.

To hold back every update from one hub, for example so an organization reviews each new
version first, turn off **Install updates automatically** in the hub's settings (**Settings →
Hubs**, pencil button), or run `tipeline hub auto-update <hub id> off`. That works for Tipeline
Hub too. Updates still show up, under **Updates**, to install when you're ready.

### Plugin updates that would break workflows

Before a new plugin version replaces the installed one, Tipeline checks every saved workflow
step that uses the plugin against it. This happens on every update, automatic or not, and for
any version, because a publisher can ship a breaking change as a minor version by mistake.
A step breaks when:

- its action no longer exists, or the plugin's group was renamed;
- its settings no longer pass, such as a new required setting or a different type;
- it uses a setting the action no longer has;
- it keeps its result in a variable, and the action now returns a different type.

If any step would break, the update isn't installed and your current version keeps working.
**Hub → Updates** lists the affected workflows, and **Review update** lists each broken step.
From there you can keep your version until the workflows are fixed, or choose
**Install … anyway**. From the CLI, `tipeline hub updates` lists the steps, and
`tipeline hub update plugin <identifier> --accept-breaking` installs anyway.

The check reads each action's declared settings and result type. It can't see a change in the
shape of a result, such as a field an object no longer has, so read the publisher's notes for
a major version.

### Workflow updates that would break what uses them

Workflows and apps that use a workflow rely on its inputs and outputs. Before a new version
of a hub workflow is installed, Tipeline checks every installed workflow that runs it as a
step, and every app runnable that runs it. An update is held when the new version:

- no longer has an input or output one of them uses, or made it private;
- has a new required input (with no default) that one of them doesn't set;
- returns an output as a type the caller's variable can never hold (a number that became a
  list). A type that may still fit, like a number that became text, isn't held.

Like a plugin update, a held workflow update waits under **Hub → Updates**, and **Review
update** names each workflow step or app runnable and what it would miss. You can keep your
version, or choose **Install … anyway**. From the CLI:
`tipeline hub update workflow <identifier> --accept-breaking`.

A workflow can't tell when an output keeps its name but starts meaning something else. That's
why publishers give such a change a new catalog identifier (see
[Workflows that call workflows](/hub/publishing#workflows-that-call-workflows)).

**Changing a workflow others use.** You can edit a hub workflow in the builder; the copy stays
shared, and the workflows that use it say *Uses a modified copy of …* on their Overview and on
the step. The next hub update replaces your change, as for any hub workflow.

**Removing one.** Deleting a workflow that others use warns first and names them (the CLI asks,
or takes `--yes`). It goes to the Trash. A workflow whose step needs it then fails with
*"Status" needs "Summary" from hub "Acme". Install it again from the Hub, or restore it from the
Trash.* Either way the step finds it again without being edited.

### Plugin updates that ask for more

A plugin version that declares more [permissions](/hub/plugins#permissions) than the installed
one (a new host it connects to, access to files, running programs) is never installed by
itself, even with automatic updates on. **Hub → Updates** lists it with what it now asks for,
and **Review update** shows the same before you install it. One that asks for the same or
less updates as usual. A hub's catalog lists each plugin's permissions; Tipeline refuses a
package that declares something else than its hub showed.

Workflows, apps and plugins all have an **Auto-update** switch and the same rules. A workflow's
is on its Overview, a plugin's is on its page, and an app's is in its **Edit** dialog.

### The Updates tab

**Hub → Updates** shows what needs you and what was installed recently. The sidebar shows a count
of what you haven't seen, and a new entry shows a notification. From the CLI, run
`tipeline hub updates`.

**Review update** shows what the new version changes before you install it:

- **Workflows:** inputs and outputs removed, changed or added, the steps that changed, any new
  access, and which apps, workflows and schedules use it.
- **Apps:** pages added and removed.
- **Plugins:** which workflows use the plugin (and the apps and schedules that run them), and
  the steps that would break if an install of this version was already held back. The new
  version's changes aren't shown before installing, because reading a plugin's package runs
  its code.

An update replaces your own edits to the item. You can go back to an earlier workflow from its
[Versions](/desktop/builder#versions) tab, but apps and plugins have no earlier versions to return to. If
you go back with Auto-update on, the next check installs a newer patch or minor version again, so
turn it off first.

If an update fails, your installed copy stays as it was, the item is marked with a sync error,
and the reason appears in the Updates tab. Tipeline tries again on the next check.

If an item disappears from its hub's catalog, your copy keeps working as installed; it's
just no longer checked for updates. If the hub can't be reached, Tipeline tries again on the
next check.

## Hubs and backups

A [full backup](/desktop/backup) doesn't include your hubs. Workflows and apps that came from
a hub are restored as local copies.

## Publishing to a hub

See [Publishing to a Hub](/hub/publishing).
