# Variables & Templates

Step parameters can use values from variables, the environment, global variables and the
previous step. Tipeline fills them in right before each step runs.

## Two syntaxes

| Syntax | Result | Use it for |
|--------|--------|-----------|
| `{{ name }}` | Always a **string** (LiquidJS) | Text: messages, URLs, file names. Supports filters and logic: `{{ name \| upcase }}`, `{% if %}` |
| `{= name =}` | The value **as it is**: number, object, array, browser, connection | Passing data and live handles to the next step. Must be the whole parameter value, with no text around it |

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
| `_env.KEY` | An environment value. See [Environment files](#environment-files) |
| `_previous` | The result of the step right before this one |
| `_run.field` | This run. See [`_run` and `_core`](#run-and-core) |
| `_core.field` | The Core running it. See [`_run` and `_core`](#run-and-core) |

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

Environment values are hidden in run output: every `_env` value a run reads, 8 characters or
longer, shows as `[REDACTED]`, because Core can't tell a token from a channel ID. One whose name
contains PASS, SECRET, TOKEN or KEY (any case, so `DRUSH_SSH_PASSPHRASE` or `db_password`) is
hidden at any length; other short values, such as a port `22` or a user `root`, stay readable.
Variables the operating system sets, such as `HOME`, `USERPROFILE`, `USER`, `PATH` or `TMPDIR`,
are never hidden: they aren't secrets, and hiding `HOME` would hide every path in your home
folder. For a value you
want to see in runs, use a workflow variable or a global variable that isn't secret. The `.env`
file itself is still plain text, so passwords and API keys are safest in a secret global
variable, unless the environment is the only way to get them to a server.

When credentials already live in **HashiCorp Vault or AWS Secrets Manager**, or a team shares and
rotates them, read them from there instead: see [Secret Vaults](/workflows/secret-vaults).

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
- `_env` values are **hidden in run output** (8 characters or longer, or any length when the name
  contains PASS, SECRET, TOKEN or KEY; never the system's own, like `HOME`; see
  [Where secret values are kept](#where-secret-values-are-kept)), but the file is **plain text**.
  Keep it readable by your account only (`chmod 600 ~/.tipeline/.env`, or **Make private** in Settings →
  Environment). For passwords and API keys, prefer a secret global variable with
  `valueFromGlobal` (below).
- `_env` reads the whole environment Core runs with, not only these files, so `{{ _env.HOME }}`
  works too.

A variable can also take its default from the environment, a global variable or a
[secret vault](/workflows/secret-vaults):

```yaml
pipeline:
  variables:
    - name: apiKey
      type: string
      secret: true
      valueFromGlobal: apiKey        # or valueFromEnv: API_KEY
```

In the workflow builder, a variable's **Value comes from** picks the same: Value, Environment,
Global or Vault.

A value passed in when the run starts (a run form, `--var`, an app) wins over these defaults.

### Where secret values are kept

- **Global secrets** are encrypted in the database, and so are the secret values a run keeps,
  including any variable a step copied a secret into. A run that can still resume keeps them
  encrypted; a run that completes erases them.
- **Run history** keeps each step's input, result and error with secrets replaced by
  `[REDACTED]`: a secret variable's value, and a global secret's, also one a step reads
  straight with `{{ _global.NAME }}`. Environment values a step reads (`{{ _env.NAME }}`, and
  variables with `valueFromEnv`) are replaced too, when they're 8 characters or longer: shorter
  ones ("dev", "1") would hide common text everywhere. A name with PASS, SECRET, TOKEN or KEY in
  it (any case) hides its value at any length. The operating system's own variables (`HOME`,
  `USERPROFILE`, `USER`, `PATH`, `TMPDIR`…) are never hidden. A step's `passphrase`, `password` or `privateKey`
  (an SSH connection's settings) is always hidden, however it was given: typed in, from a plain
  variable or an object, or from the environment. Since this goes by value, other text that
  happens to equal one is hidden as well, so a very short passphrase can blank out the same
  letters elsewhere in that run. The run page, apps, the CLI and Server viewers see the
  same; the steps themselves still get the real values. History saved before this was masked
  once, the first time Core started with it, for every secret it still knew; a secret changed
  since then can't be recognised. For environment values, that pass also reads back the value
  each step was given from its stored input, so an `.env` token changed since is still found;
  it ran again once for the secret-looking names and stored passphrases.
- **Values read from a [secret vault](/workflows/secret-vaults)** are never saved, not even
  encrypted: a run that resumes reads the vault again. How Core signs in to each vault is
  encrypted like the credentials below.
- **Assistant API keys, hub tokens and remote tokens** are encrypted in the database the same way.
- **A value written into a workflow** (`value:` on a secret variable) is encrypted in the
  database, in the workflow and its saved versions; the workflow uses it as usual.
- **Exports and backups** leave secret values out unless you ask for them: the variable is
  there with an empty value, for whoever uses the file to fill in their own.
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
