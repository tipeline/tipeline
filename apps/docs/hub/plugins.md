# Plugins

A **plugin** adds a group of actions to Tipeline (for example `drupal.createContent` or
`googledocs.createDoc`) without changing Tipeline itself. Plugin steps work like built-in
ones: in the builder, in workflow files, in apps and with the assistant.

## Installing a plugin

- **From a hub:** open **Hub → Plugins** and click **Install**, or run
  `tipeline hub install plugin <hubId> <identifier>`. See [Hubs](/hub). To see what's
  available first, browse the [plugins on Tipeline Hub](https://hub.tipeline.com/browse?type=plugin)
  (Drupal, Drush, Gmail, Google Drive, Google Docs, …).
- **By hand:** put the plugin's folder in `~/.tipeline/plugins/` (for example
  `~/.tipeline/plugins/drupal/index.mjs`), then open **Plugins**. If it has a `package.json`
  with dependencies, run `npm install` in its folder first. Don't use `hubs` or `.staging`
  as the folder name: Tipeline keeps hub plugins and updates in progress there. A plugin
  added by hand is named `local/<group>` (for example `local/drupal`), so it sits next to
  a hub's plugin with the same group instead of replacing it, and hub updates never touch it.
  Workflow files you run or install yourself use your `local/…` plugin first.

A new plugin is listed **turned off**, because its code runs inside Core with full access to
your computer. **None of its code runs while it's off**: Tipeline reads what it is from its
`package.json` (see [Permissions](#permissions)), not by running it. Read it, or trust where it
came from, then turn it on with its switch: Tipeline shows what it declares it can do first.
Its actions are available right away; until then its page doesn't list them. Installing a hub
workflow that needs a plugin offers to install and turn it on for you (see
[Hubs](/hub#installing)).

## Managing plugins

**Plugins** in the sidebar lists every plugin, with its key (`tipeline/gmail`), source,
version, author and switch. Opening the page rescans `~/.tipeline/plugins/`. Turning a plugin
off tells you which workflows use it: their steps can't run while it's off.

**Remove** (on a plugin's page, or `tipeline plugin remove <key>`) uninstalls it for good: its
actions stop working, and its folder moves to `~/.tipeline/removed-plugins/`, so it doesn't
come back when Core restarts. You're told first which workflows use it; they report it as
missing until a plugin with that key is installed again.

| Warning | What it means | What to do |
|---------|---------------|-----------|
| Group conflict | Its `group` is a built-in group, or another folder from the same source has it, so it wasn't loaded | Rename `group` in the plugin's `index.mjs`, then restart Core |
| Folder missing | Its folder was moved or deleted | Put the folder back, or remove the listing |

The examples in the repo's `examples/plugins/` folder (`greeting`, `invoicing`, `drupal`,
`google-docs`, `text-case`) are a good starting point.

## Writing a plugin

A plugin is a folder with an `index.mjs` (or `index.js`) whose default export describes the
group:

```js
// ~/.tipeline/plugins/greeting/index.mjs
export default {
  group: 'greeting',                 // required: the action group, unique
  name: 'Greeting Plugin',
  description: 'Builds simple greeting and farewell messages.',
  author: 'Tipeline',
  version: '1.0.0',

  actions: {                         // required: one async function per action
    async sayHello(params) {
      const name = params?.name?.trim();
      if (!name) throw new Error('greeting.sayHello: "name" param is required');
      return `Hello, ${name}!`;
    },
  },

  params: {                          // the form the builder shows, and validation
    sayHello: [{ name: 'name', type: 'string', label: 'Name', required: true }],
  },
};
```

```yaml
- group: greeting
  name: sayHello
  params:
    name: "{{ userName }}"
  destination: greeting
```

An action receives its parameters with templates already filled in, and returns its result.
Throw an `Error` to fail the step; the message is shown in the run.

### Export reference

| Key | Required | What it does |
|-----|:--------:|--------------|
| `group` | ✓ | The action group. Must not clash with a built-in group or another plugin. |
| `actions` | ✓ | `{ actionName: async (params) => result }` |
| `name`, `description`, `author`, `version` | | Shown on the Plugins page. `version` is free text. |
| `image` | | A URL, or a path inside the plugin folder |
| `params` | | Per action: the fields the builder shows. Also turned into validation that runs before every step. |
| `docs` | | Per action: `{ description, example }` shown in the builder |
| `returns` | | Per action: the result's type (`string`, `number`, `boolean`, `object`, `array`, `any`), so the builder offers the right variables as `destination` |
| `rules` | | Per action: fields that become required when another field has a value |
| `cacheable` | | Action names whose results may be [cached](/workflows/caching#plugins) |

### Parameter fields

```js
params: {
  sendInvoice: [
    { name: 'email', type: 'string', label: 'Email', required: true, pattern: '^[^@]+@[^@]+$' },
    { name: 'currency', type: 'string', enum: ['USD', 'EUR'], default: 'USD' },
    { name: 'amount', type: 'number', min: 0, precision: 2 },
    { name: 'sendCopy', type: 'boolean', default: false },
    { name: 'ccEmail', type: 'string' },
    { name: 'connection', type: 'variable' },
  ],
},
rules: {
  sendInvoice: [{ when: { field: 'sendCopy', equals: true }, require: ['ccEmail'] }],
},
```

| Field | Meaning |
|-------|---------|
| `name` | Parameter name |
| `type` | `string`, `number`, `boolean`, `date`, `html`, or `variable`: a live value from an earlier step (a browser, a connection), picked from the step's variables and passed as `{= name =}` |
| `component` | `textarea` for long text, `datetime` for a date and time |
| `label`, `description` | Shown in the builder |
| `default`, `required` | Default value, and whether it must be set |
| `enum` | Allowed values (strings); shown as a dropdown |
| `pattern` | A regular expression the string must match |
| `min`, `max` | Number limits, or string length limits |
| `precision` | Maximum decimal places for a number |
| `file` | `"read"` or `"write"`: the value names a file or folder on this computer (or a list of them; relative paths start at the workflow file). A plugin that declares `files: "workflow"` gets exactly these opened for the step, and nothing else. `"write"` includes creating it, and missing folders on the way. |

Every field except `variable` also accepts a `{{ }}` or `{= =}` template.

### Credentials

Don't put keys or passwords in the plugin. Take them as parameters, so workflows can pass
them from [global variables](/desktop/variables) (or `_env` for a setting that changes from one
machine to another):

```yaml
- group: drupal
  name: getContent
  params:
    baseUrl: "{{ _global.drupalBaseUrl }}"
    auth: "Basic {{ _global.drupalAuth }}"
    contentType: article
    uuid: "{{ uuid }}"
```

### Trying it out

1. Put the folder in `~/.tipeline/plugins/`.
2. Open **Plugins** (it rescans the folder) and turn the plugin on.
3. Add one of its steps in the builder, or run a workflow file with
   `tipeline workflow run`.

After editing `index.mjs`, restart Core (`tipeline stop`, then `tipeline start`) to load the
new code: Node keeps the first version of a module it imported.

### Permissions

A plugin says what it needs in its `package.json`, under `tipeline`. Tipeline reads this as
data, so it can list a plugin and show what it can do without running any of its code:

```json
{
  "name": "tipeline-plugin-gmail",
  "version": "1.1.3",
  "type": "module",
  "tipeline": {
    "group": "gmail",
    "name": "Gmail",
    "permissions": {
      "network": ["gmail.googleapis.com"],
      "files": "workflow",
      "programs": false
    }
  }
}
```

| Permission | Values | Shown as |
|---|---|---|
| `network` | the hosts it connects to (`api.github.com`, `*.googleapis.com`), `"workflow"` (the addresses a workflow gives it, like a site URL) or `"any"` | "Connects to api.github.com" |
| `files` | `false`, `"workflow"` (files your workflows name), `"read"` (anywhere), `"write"` (read and write anywhere) | "Reads and writes files your workflows point it to" |
| `programs` | `false`, `true` | "Runs programs on this computer" |

- `group` and `name` must match what `index.mjs` exports.
- Declare everything it uses, and nothing more. A plugin that declares nothing shows as
  **Not declared: full access**.
- Tipeline shows the permissions on the hub before install, when turning the plugin on, and on
  its page. An update that declares more than the installed version (a new host, files,
  programs) waits for your review instead of installing by itself.
- **Files and programs are enforced.** A turned-on plugin runs in its own process, never in
  Core, started with only what it declared: it can't read or write files it wasn't given or
  start programs it didn't declare, and it can't see Core's memory or other plugins' data. It
  starts on first use and stops after a few idle minutes; the first step after that waits a
  fraction of a second.
- `files: "workflow"` means the params you mark with `file: "read"` or `"write"` (see
  [Parameter fields](#parameter-fields)): Tipeline opens exactly the files a step names
  there, and the plugin's own folder. Mark every param that names a local file, or the plugin
  can't open it.
- `programs: true` is full access in practice: Node's limits don't reach a program a plugin
  starts, so Tipeline says so, and such a plugin gets no sandbox.
- **On macOS, the plugin's process also runs in the system's sandbox**, so even code written to
  get around Node's limits can't read your files or reach the network outside what it declared.
  Its only way out is a proxy in Core that lets through the hosts in `network`: `fetch`,
  `http` and `https` use it without any change to the plugin. A plugin that opens its own
  socket, or connects to a host it didn't declare, fails, and the step's error says which host
  was refused. The plugin's page says **Isolated by macOS**.
- **Elsewhere, the network isn't enforced** (Windows and Linux for now, or a Mac where the
  sandbox check fails). Node 24 has no permission for it, so a plugin can connect to hosts it
  didn't declare. Tipeline shows and reviews what it declares, Tipeline Hub's catalog checks it
  against the code, and the plugin's page says **Runs in its own restricted process** (see
  [the design](/internals/organization-trust)).
- A plugin that declares nothing runs in its own process with full access.

### Packages

Most plugins need nothing beyond Node's built-in modules (`fetch`, `crypto`, `fs`, …), and
then they need no `package.json` dependencies at all. When yours uses npm packages, list them
under `dependencies` in its `package.json`, run `npm install` in the plugin folder, and publish
the **`package-lock.json`** with the plugin. Installing it from a hub runs `npm ci` in its
folder, which installs exactly the versions the lockfile pins and checks each package against
the lockfile's integrity hash. A plugin that lists packages without a lockfile is refused, so
nobody gets packages you never tested. A plugin with no dependencies skips this step.

Install scripts never run: a package's `postinstall` would otherwise run code on the user's
computer before they turn the plugin on. So packages that compile code when installed (such as
`better-sqlite3` or `canvas`) or download extra files in a `postinstall` step don't work in a
plugin installed from a hub. The Desktop app brings its own npm, so installs work on computers
without Node.js; a Core started with `tipeline start` uses the npm from your own Node.js
installation, with the same rules.

### Publishing

Zip the folder (with `index.mjs` at the root of the zip) and add it to a hub's `hub.json`
with `"type": "plugin"` and its `group`. See [Publishing to a Hub](/hub/publishing#plugins).
