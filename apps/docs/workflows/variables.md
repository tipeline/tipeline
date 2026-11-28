# Variables & Templates

Step parameters can use values from variables, the environment, global variables and the
previous step. Tipeline fills them in right before each step runs.

## Two syntaxes

| Syntax | Result | Use it for |
|--------|--------|-----------|
| `{{ name }}` | Always a **string** (LiquidJS) | Text: messages, URLs, file names. Supports filters and logic: `{{ name \| upcase }}`, `{% if %}` |
| `{= name =}` | The value **as it is** — number, object, array, browser, connection | Passing data and live handles to the next step. Must be the whole parameter value, with no text around it |

Both take dot and bracket paths: `{{ order.items[0].sku }}`, `{= response.data.users =}`.

```yaml
- group: browser
  name: goTo
  params:
    browser: "{= browser =}"            # the live browser from an earlier step
    url: "https://example.com/{{ slug }}"  # text built from a variable
```

## What you can reference

| Reference | Resolves to |
|-----------|-------------|
| `name` | A variable of this workflow |
| `_global.name` | A [global variable](/desktop/variables) |
| `_env.KEY` | An environment value — see [Environment files](#environment-files) |
| `_previous` | The result of the step right before this one |
| `_run.field` | This run — see [`_run` and `_core`](#run-and-core) |
| `_core.field` | The Core running it — see [`_run` and `_core`](#run-and-core) |

Names starting with `_` are reserved for Tipeline, so a workflow variable can't be called
`_env`, `_global`, `_previous`, `_run` or `_core` (variable names must start with a letter or digit).

## Storing results

A step's `destination` stores its result in a variable. Prefix it with `_global.` to write a
global variable instead:

```yaml
- group: http
  name: request
  params:
    url: "{{ apiUrl }}/token"
  destination: tokenResponse        # a workflow variable

- group: object
  name: getProperty
  params:
    object: "{= tokenResponse =}"
    property: "data.access_token"
  destination: _global.apiToken     # a global variable, kept for later runs
```

The **Set variable** step (`variable.set`) takes the same `_global.` prefix in its `name`.

## `_previous`

`_previous` is the result of the step that ran just before, without storing it first:

```yaml
- group: math
  name: multiply
  params: { multiplier: 6, multiplicand: 7 }

- group: system
  name: message
  params:
    text: "Result: {{ _previous }}"     # → "Result: 42"
```

It walks into objects like any variable: `{{ _previous.name }}`.

It only reaches back one step, inside the same block: it's empty at the start of every loop
iteration and every If/Else branch. After an If, Switch or Else If step, it holds that
step's own bookkeeping, not the last data. Use a named variable for anything you need
further on.

## `_run` and `_core` {#run-and-core}

Read-only facts about the run and the Core running it. Every field is text.

| Reference | Value |
|-----------|-------|
| `_run.id` | The run's identifier (empty for a run that isn't saved, like an app lookup) |
| `_run.workflow` / `_run.workflowName` | The workflow's identifier and name |
| `_run.trigger` | What started it: `manual`, `schedule`, `app`, `workflow` (a sub-workflow), `webhook` or `mcp` |
| `_run.user` | The email of the signed-in Server user who started it; empty otherwise |
| `_run.parentId` | The run that started this one, for a sub-workflow |
| `_run.startedAt` | When it started (ISO time) |
| `_core.id` | The Core's name: `TIPELINE_CORE_NAME`, or the hostname when that isn't set |
| `_core.host` | The hostname |
| `_core.platform` | `mac`, `linux` or `windows` |
| `_core.version` | The Tipeline version |

```yaml
- group: system
  name: message
  params:
    text: "{{ _run.workflowName }} ({{ _run.trigger }}) on {{ _core.id }}"
```

When workers share a queue, `_core` is the worker that runs the step, not the Core that
queued it. Set `TIPELINE_CORE_NAME` on each worker so the names stay the same when a
machine is replaced.

## Global variables or the environment?

Start with **global variables**. You set them on the Variables page, they can hold numbers,
lists and objects as well as text, secret ones are encrypted and hidden in run output, and
backups include them.

Use the **environment** (`_env`, `valueFromEnv`) when the value comes from where Core runs, not
from the workflow:

- **A Tipeline Server, a container or CI.** Deploy tools and secret managers pass settings as
  environment variables, so the same workflow can read a different `API_URL` on each machine.
- **Values the machine already has**, such as `{{ _env.HOME }}`.
- **Workflow files run from a folder.** A `.env` next to `report.yaml` goes with that folder,
  so a staging copy and a production copy can sit side by side.

Environment values are plain text and aren't hidden in run output, so passwords and API keys
still belong in a secret global variable, unless the environment is the only way to get them to
a server.

## Environment files

`{{ _env.KEY }}` reads `KEY` from, in this order:

1. the environment Core was started with,
2. a `.env` file next to the workflow file (only when you run a file, e.g.
   `tipeline workflow run report.yaml`),
3. `~/.tipeline/.env`.

```ini
# ~/.tipeline/.env
REPORTS_DIR=/Volumes/Shared/reports
API_URL=https://staging.example.com
```

- In the Desktop, **Settings → Environment** creates `~/.tipeline/.env`, opens it in your text
  editor and lists the names it sets. It never shows the values. The same names are under
  `_env` in a step field's insert menu (`{}`) and when you type `{{ _env.`. On a Tipeline Server
  workspace they're left out, since runs there read the server's environment.
- The files are read again for every run, so an edit applies from the next run on. You don't
  need to restart Core.
- The file is **plain text** and `_env` values aren't hidden in run output. Keep it readable by
  your account only (`chmod 600 ~/.tipeline/.env`, or **Make private** in Settings →
  Environment). For passwords and API keys, prefer a secret global variable with
  `valueFromGlobal` (below).
- `_env` reads the whole environment Core runs with, not only these files, so `{{ _env.HOME }}`
  works too.

A variable can also take its default from the environment or a global variable:

```yaml
pipeline:
  variables:
    - name: apiKey
      type: string
      secret: true
      valueFromGlobal: apiKey        # or valueFromEnv: API_KEY
```

A value passed in when the run starts (a run form, `--var`, an app) wins over these defaults.

### Secret variables never hold their value

A workflow travels: its versions, the Trash, exports, the hub and the assistant all carry it. So a
variable marked `secret: true` can't have its value written in. It gets it from one of these:

- **A global secret**, with `valueFromGlobal` (or read it straight in a step with
  `{{ _global.NAME }}`). Global secrets are stored encrypted. In the Desktop, ticking **Secret**
  on a workflow variable replaces the value field with **Where the value comes from**, where you
  pick a global secret or create one on the spot.
- **The environment**, with `valueFromEnv`.
- **The run**: a run form, an app, a schedule, a parent workflow, the assistant or `--var` gives
  it when the run starts. Tick **Required** so a run without it stops before the first step.

A workflow that writes a secret's value in is refused when it's saved, installed (from a file or
the hub) or run from a file, with a message saying which variables. Workflows saved before this
rule had their values moved to global secrets the first time Core started with it: each value
became a global secret named after the variable (or after the variable and the workflow, when
that name was taken by something else), and the workflow now points to it. The Core log lists
each one. Older versions of a workflow point to the same global secret, or lose a value nothing
uses any more. A backup made before is restored the same way.

### Where secret values are kept

- **Global secrets** are encrypted in the database, and so are the secret values a run keeps,
  including any variable a step copied a secret into. A run that can still resume keeps them
  encrypted; a run that completes erases them.
- **Assistant API keys, hub tokens and remote tokens** are encrypted in the database the same way.
- **Workflows** never hold secret values (see above), so exporting or sharing one carries none.
- **Backups** leave global secrets' values out unless you ask for them.
- A token a workflow saves to a file (some OAuth examples use `~/Tipeline/.tokens/token.json`) stays
  as that workflow wrote it. Keep tokens in a secret global variable instead.
- **On a Tipeline Server**, viewers see secret values as empty, and only admins can read API keys and
  tokens ([who can see what](/server#who-can-see-credentials)).
- The key is in `~/.tipeline/.database/secret.key`. It protects the database when it's copied on its
  own, not from someone who can read your whole home folder. Back it up along with the database:
  without it, encrypted values can't be read and have to be set again.

## Overriding variables when you run

```bash
tipeline workflow run report.yaml --var month=2026-04 --var format=pdf
```

Apps, sub-workflows and the assistant can only set `public` and `protected` variables. See
[Visibility](/workflows/files#visibility).
