# Sub-workflows from a hub (design)

**Status:** built on branch `feat/hub-subworkflows` (2026-12-18), not merged. Design agreed the
same day (see Decisions). Where the build differs from the proposal, see "Built" at the end.

## The problem

A workflow runs another one with `subtask.exec`, naming the child by `identifier` (random per
install) or `path` (a file). What happens today, from the code:

- **File installs work.** `Core.installValidated` → `Core.resolveSubtaskPaths` finds every
  `subtask.exec` step with a `path` (also nested in loops and conditions), installs the child
  file or reuses an unedited copy installed from the same file (`Core.installOrReuseFile` →
  `findSameWorkflow`), and stores the step with `identifier` instead of `path`.
- **Hub installs don't.** `HubSyncService.fetchAndValidateTask` downloads one file, pins its
  plugin steps and validates it; `installTask` saves it. A `path` has no file next to it on
  the hub, and an `identifier` is the author's. The workflow installs and then fails at run
  time with `Sub-workflow not found: identifier "…"`.
- **Apps solve this for themselves.** `workflows: { alias: { hub: <catalog id> } }` is resolved
  by `HubSyncService.resolveHubWorkflows`: reuse the workflow installed from the same hub
  (`TaskService.getByHubRef`), else `installTask` it. The app keeps only `{ identifier }`
  afterwards, and an app update re-resolves. Nothing checks that the workflow still takes the
  inputs and returns the outputs the app's runnables use.
- **A contract check already exists, for the assistant.** `checkSubworkflows` in
  `engine/WorkflowAuthoring.ts` checks a draft's `subtask.exec` steps against the installed
  child: each `props` key is a variable that isn't private and isn't `output: true`, the child's
  required inputs without a default are all set, and each `outputs` source is a variable that
  isn't private. That is what the install and update checks below reuse.

## The reference: `hub:` on `subtask.exec`

A step names a workflow from its own hub by catalog identifier, next to `props` and `outputs`:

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

- **Param name `hub`**, the same word an app uses (`{ hub: list-orders }`). The value is a
  catalog identifier only: no hub id, no prefix. So it can only mean an item of the hub the
  parent came from. A value with `:` or `/` in it is refused at install ("names a workflow on
  another hub; a hub workflow can only call workflows from its own hub").
- **Once installed, the step keeps both:** `{ hub: drupal-health-summary, identifier: <local id> }`.
  Runs use `identifier`, so nothing is fetched at run time. `hub` remains so updates, checks and
  error messages know where the child came from.
- **Schema:** `hub: z.string().optional()` in `packages/schemas/src/actions/subtask.ts`
  (runtime and creation). A step written by hand needs one of `identifier`, `path` or `hub`.
  An installed step may have `hub` and `identifier` together, and nothing else may.

### Should a relative `path` also work on hub install?

The idea: a catalog parent written with `path: ./drupal-health-summary.yml` would work from
disk, and a hub install would map that path to the catalog item whose `file` is that path.

**Recommendation: no. `hub:` is the only hub reference.** Reasons:

- The hub's file layout is the publisher's build output (checksummed, signed, maybe renamed by
  the catalog's build). Matching paths would tie installs to it without anyone noticing, and a
  renamed file would break parents with a message about a path the user never saw.
- Two ways to say one thing means two code paths and two sets of tests and docs.

What covers the "works from disk" need instead: **a file install accepts `hub: x`** when exactly
one workflow is installed from a hub with catalog id `x`, and stores that identifier like the
hub install does. With none or several it refuses: `"Drupal status" calls "drupal-health-summary"
from a hub. Install it from its hub first, then install this file again.` An author testing from
disk installs the children from their own local-folder hub once. The catalog repo's `check` can
then verify that each `hub:` names an item of the same catalog (out of scope here).

### A plain `identifier` in a hub workflow

A hub workflow whose `subtask.exec` uses a literal `identifier` (not a `{{ }}` template) can't
work on anyone else's machine. **Recommendation: refuse it at hub install:** `Workflow "Drupal
status" from hub "Acme" calls a workflow by an identifier from its author's computer
("k3j…"). Ask the hub's owner to publish it with hub: <catalog id>.` A `path` gets the same
treatment. (Decision 1.)

## Where each check runs

New module `apps/core/src/hub/HubSubworkflows.ts`, used by `HubSyncService`, `Core` and the
`subtask` action. Its parts:

- `hubRefs(actions)`: every `subtask.exec` step with `hub`, at any depth (same walk as
  `collectSubworkflowSteps`, which moves to a shared util).
- `contractProblems(step, childSource)`: the rule from `checkSubworkflows`, pulled out of
  `WorkflowAuthoring.ts` so both use one function. It returns missing names by kind instead of
  sentences: `missingInputs` (no such variable, private, or an output), `missingRequired` (a
  required input without a default the step doesn't set), `missingOutputs` (no such variable,
  or private).
- `appContractProblems(appSource, childIdentifier, childSource)`: the same for an app's
  runnables that use the child. Inputs follow the same rule; outputs use the stricter app rule
  from `Pipeline.collectOutputs` (not private, **not secret**), since an app never gets secrets.

On outputs and secrets: a sub-workflow *can* read a secret today (`propagateOutputs` copies it
and marks it sensitive), and the authoring check allows it. So the sub-workflow check stays
"not private" and only apps add "not secret". Following the brief literally ("not secret" for
sub-workflows too) would reject parents that work today. Decision 2.

### Install (`HubSyncService.installTask`)

Plan first, then write, so a refused install leaves nothing behind (apps today leave the
workflows they already installed; this does better):

1. Fetch and validate the parent (`fetchAndValidateTask`: checksum, signature, plugin pinning,
   action params, organization policy), as today.
2. For each `hub:` ref, recursively: check the catalog has a `task` item with that id; take the
   copy installed from this hub (`getByHubRef`) or else fetch and validate the child the same
   way. Every child goes through the same plugin, signature and policy checks as a workflow
   installed on its own.
3. **Cycles:** build the call graph over catalog ids (fetched children's `hub:` refs, and the
   `hub:`/`identifier` calls of children already installed). A path back to the parent refuses
   the install: `Can't install "A" from hub "Acme": it calls "B", which calls "A" again.`
4. **Contract:** check each step against the child it will use. If an installed child lacks a
   name, fetch the hub's latest child and check that. If the latest has the names, the plan
   includes **updating** the child (the child-update checks below run too, so updating it for
   this parent can't break another parent). If the latest still lacks them, refuse:
   `Can't install "Drupal status" from hub "Acme": it uses "Drupal health summary" with the
   input "site" and the output "summary", and the hub's version 1.4.0 of it doesn't have them.`
5. Write, children first (deepest first), then the parent, with each step stored as
   `{ hub, identifier }`.

**Before install, in Desktop:** `hubItemDetail` (workflow) and `HubWorkflowCatalog.preview` list
"Also installs: Drupal health summary" (and "Uses your installed …" for reused ones). They also
show what the parent and new children can do together, and the plugins they need, like
`appDetail` already does for an app's workflows. That is the permission review for the children.
Installing from the Assistant's hub proposal uses the same preview.

### Parent update (`updateTask`)

Each update re-resolves every `hub:` ref with the same planning as install. Reuse is keyed on
(hub, catalog id), so an **unchanged reference resolves to the same identifier** without
comparing old and new steps. A **changed or new reference** reuses or installs, which gives a
new identifier. A child that was removed is installed again.

Two additions to the existing update path:

- **Automatic updates and new children.** `holdIfItCanDoMore` compares the parent's
  capabilities only. When an update would install a new child, the "after" report includes
  that child's capabilities. Something the parent couldn't do before, by itself or through a new
  child, holds the update for review (`permissions_waiting`), as now.
- **Missing names** (rule 4 above) update the child first or refuse, like install. In an
  automatic update a refusal is recorded as `failed` with the same message.

### Child update (`updateTask` on a workflow others call)

After `fetchAndValidateTask` and before `markSynced`, find every installed workflow that calls
it (`WorkflowUsageService.calledBy`, which reads `identifier` from steps, including local
workflows that call a hub workflow) and every app that uses it (`usedBy`). Check each one
against the new source. Any problem throws
`HubUpdateHeldError('breaks', version, message, problems)`, as plugin updates do
(`pluginUpdateProblems`):

```
Version 2.0.0 of "Drupal health summary" would break 2 workflows and 1 app, so it wasn't installed:
  "Drupal status", step "Get summary": input "site", output "summary"
  "Weekly report", step "Summary": needs the new input "environment"
  App "Site dashboard", page "Overview", runnable "health": output "summary"
```

- This applies to manual and automatic updates alike. `updateTask` gets `acceptBreaking` like
  `updatePlugin`, which Desktop's "Install anyway" sends.
- `noteUpdateProblem` already records `breaks` as `breaks_workflows` attention. `problems`
  grows a second shape (`{ kind: 'subworkflow' | 'app', workflow|app, step|runnable, missing }`)
  next to `PluginStepProblem`. `HubUpdates.vue` / `HubUpdateDialog.vue` show both.
- `previewUpdate('task')` returns the same `problems`, so the review dialog shows the breakage
  before **Update now**.
- **The update check** (`runHubCheck` → `syncInstalledForType` → `updateTask({ automatic })`)
  needs no change of its own: the held error is recorded there.

### Remove (`Core.taskUninstall` → Trash)

- **Warn, don't refuse.** The Trash makes it reversible. Desktop's delete dialog already shows
  `WorkflowUsageWarning` ("Used by"), so that covers it. The CLI's `workflow delete` prints the
  callers and asks for `--yes`, as it does for apps.
- **Run time, child gone:** in `GroupSubtask.exec`, when the record isn't found and the step has
  `hub`, look for a workflow installed from the parent's hub with that catalog id (a local DB
  lookup, nothing fetched). If found (reinstalled, new identifier), run it. The parent's stored
  identifier is fixed on its next save or update. If not found:
  `"Drupal status" needs "Drupal health summary" from hub "Acme". Install it again from the Hub,
  or restore it from the Trash.` The name comes from the catalog's cached entry when there is
  one, else the catalog id. A restore from the Trash keeps the identifier, so the parent just
  works again.

### Edited children

- Hub installs don't record `metadata.installedSourceHash` today; file installs do (that is how
  `TaskService.fileInstalls` knows `edited`). `installFromHub` and `markSynced` will set it, so
  "edited" means the source differs from what the hub install or update saved.
- A parent whose child is edited gets a note: `Uses a modified copy of "Drupal health summary".
  Changes to it affect every workflow that uses it.` A new Core call (`workflowNotes(identifier)`)
  returns these notes (modified child, missing child, contract problem against the installed
  child). Desktop shows them on the workflow Overview (a notes card) and on the
  `subtask.exec` step in the builder (sidebar note, like app ProblemNotes). There's no
  general "workflow problems" list in Desktop today. A badge in the workflows list too
  (decision 5).
- The child stays shared. No private copies.

### Alerts from children

Options:

1. **An option on `subtask.exec`** (`muteAlerts: true`).
2. Core always mutes `alert.*` in child runs. This changes today's behavior for every parent,
   including ones that rely on the child's alerts.
3. A convention: children take an input like `notify`. Every author re-implements it, and
   nothing checks it.

**Recommendation: 1, `muteAlerts: true`.** The child Task carries the flag down its call stack
(grandchildren too, also into `async` children through `submitDetachedJob`). `keepsNoAlerts`
returns true for it, so `alert.raise` / `alert.resolve` save nothing and return `id: null` as for
a draft. The child's run notes `Alert "…" not raised: muted by "Drupal status"`, so it isn't
invisible. The parent decides what to raise from the outputs.

**Email is different:** Core can't tell a notification email from a child whose whole job is
sending one (a "send report" helper). That stays a convention, documented in the hub docs: a
child that sends notifications takes a boolean input (`notify`, default true), and parents pass
`false`.

### Apps (`updateApp`, `installApp`, child update)

- A child update checks apps as above (`appContractProblems`), held the same way.
- `resolveHubWorkflows` checks each runnable against the workflow it resolves. A missing name
  first updates the workflow from the hub, and otherwise refuses. The message names the app,
  page, runnable and names.
- Apps store `{ hub, identifier }` like steps (decision 6), so they get the same lookup by
  hub ref after a child is reinstalled.

## Rule for authors (docs, not code)

In `apps/docs/hub/publishing.md`, a new section "Workflows that call workflows":

- Use `hub: <catalog id>`, same hub only. Installs bring the child along. There is one copy of
  each child, always the latest.
- Tipeline holds an update that removes or renames an input or output a parent uses, or adds a
  required input. It **can't** see a change in meaning (same name, other values). If an
  output starts meaning something else, publish the child under a new catalog id
  (`drupal-health-summary-2`) and move parents to it.
- Children that notify take a `notify` input. Parents that don't want the child's alerts use
  `muteAlerts: true`.

## Tests (apps/core, Vitest)

`HubSubworkflows.test.ts` and additions to the HubSyncService tests, with a local-folder hub
fixture:

| Rule | Test |
|---|---|
| reuse | child already installed from the hub → parent's step gets its identifier, nothing installed |
| install | child not installed → installed first, step stored as `{ hub, identifier }` |
| nested | ref inside a loop / condition branch is resolved |
| changed reference | parent update renames ref → new identifier; unchanged ref keeps the old one |
| missing input | installed child lacks a prop → child updated from hub; hub lacks it too → refused, message names parent, child, names; nothing written |
| required input | child update adds a required input a parent doesn't set → held |
| held update | child update drops an output a parent reads → `HubUpdateHeldError('breaks')`, attention recorded; `acceptBreaking` installs |
| app held | child update drops an output an app runnable lists → held |
| edited child | edit installed child → parent's notes say "modified copy"; hub update clears it |
| removed child | child in Trash → run error names child and hub; reinstall → run finds it by hub ref |
| cycle | A → B → A on hub → install refused, nothing written |
| other hub | `hub: other:x` refused; ref to an item only on another hub → "not on hub …" |
| author identifier | literal `identifier` / `path` in a hub workflow → refused |
| file install | `hub: x` with one installed copy → resolved; none → refused |
| mute | `muteAlerts` → child's `alert.raise` saves nothing, note on run |

## Delivery after approval

Core (schemas, `HubSubworkflows.ts`, HubSyncService install/update/preview, `GroupSubtask`
fallback + mute, `TaskService` hash, `workflowNotes`, CLI delete warning), Desktop (install
preview "Also installs", held-update rendering of the new problem shape, Overview notes card,
builder step note, `hub` shown read-only on the step), docs (`subtask.ts` JSDoc + schema
descriptions → `npm -w apps/docs run generate`, `hub/publishing.md`, `hub/index.md`,
`apps/index.md`). The catalog repo is out of scope.

## Decisions (2026-12-18)

1. **Literal `identifier` / `path` in a hub workflow is refused at hub install.** No workflow in
   `../tipeline-catalog` uses `subtask` today, so nothing published stops installing.
2. **Secrets:** a sub-workflow may hand a secret output to its parent (it stays masked, as at run
   time today). An app never gets one. See "Secrets" below.
3. **Types:** an update is held for a missing or renamed name, a new required input, or a type
   that can't fit (`typeFit === 'no'`: a number output that becomes a list). A type that might fit
   (`maybe`: a number that becomes text, which works when the text is "42") isn't held.
4. **Edited hub workflows keep updating automatically.** An update replaces local edits, as
   today, and the "modified copy" note goes away with them.
5. **Notes show** on the workflow Overview (card), on the `subtask.exec` step in the builder, and
   as a badge in the workflows list.
6. **Apps store `{ hub, identifier }`** like steps do, so they get the same fallback after a
   child is reinstalled. `appWorkflowIdentifiers` and the app schema accept it.
7. **Picking another workflow on a step that has `hub`** drops `hub` on save. The step becomes
   a plain local call.
8. **An identical, unedited copy that isn't from the hub is linked to the hub by default**
   instead of installing a second copy. The copy must match by `contentFingerprint` after
   plugin pinning, be unedited (`edited === false`), not be a draft, and not be linked to
   another hub. If more than one copy matches, none is linked.
   - Linking adds a `task_hub_link` row (hub, catalog id, version, `auto_update` on) and sets
     `installedSourceHash` for the hub source. The identifier stays the same, so existing
     callers keep working.
   - The install preview says "Links your installed "Drupal health summary" to hub "Acme"; it
     will update from there" and offers **Install a separate copy**. The CLI prints the same line
     and takes `--separate-copies`.
   - `resolveHubWorkflows` does the same for an app's `hub:` workflows.

### Secrets

A secret is a value Tipeline hides (a password, a token). Today a parent can receive a secret
from a child it calls (`propagateOutputs` copies it marked sensitive). It stays masked in run
history, logs and the variables panel. Apps never receive one (`Pipeline.collectOutputs`).

Why that's no wider than before: a hub parent can only call children from its own hub, and
each one went through the same review at install. The child could already use the secret
itself, so passing it to its parent gives that hub nothing new. The stricter option is to refuse
secret outputs between hub workflows. It would break the usual "log in and return a token"
helper.

## Built

Where things live, and where the build differs from the text above:

- **Contract check:** `engine/SubworkflowContract.ts` (`subworkflowContract`, `runnableContract`),
  also used by the assistant's draft check (`WorkflowAuthoring.checkSubworkflows`), whose
  messages are unchanged. App runnables also refuse an input that is an output (`output: true`),
  as `Core.appRun` does.
- **Planning, linking, callers:** `hub/HubSubworkflows.ts` (`planHubSubworkflows`,
  `callerProblems`, `findLinkableCopy`, `reconcileHubSteps`, `withoutHubIdentifiers`), called
  from `HubSyncService.installTask`, `updateTask`, `resolveHubWorkflows` and `previewUpdate`.
  A held update's `problems` are `CallerProblem`s (they have `caller`) next to the plugin ones
  (`HeldProblem` in `HubUpdatePolicy`).
- **Linking** compares `comparableFingerprint` (`utils/comparableWorkflow.ts`, shared with
  `Core.findSameWorkflow`). A copy installed from a file has its own sub-steps resolved to local
  identifiers, so in practice only workflows that call no other workflow get linked.
- **Edited:** `TaskService.hubEdited` (hash saved by `installFromHub`, `markSynced`, `linkToHub`).
- **Notes:** `engine/WorkflowNotes.ts`. No new IPC channels: `taskDetail` carries `notes`,
  `taskList` carries a `notes` count per workflow. Desktop: `WorkflowNotesBanner` on the
  Overview and in the step's edit dialog (with "From the hub: …"), a badge in the list.
- **Run time:** `GroupSubtask.exec` and `Core.resolveAppRunnable` look up a missing workflow by
  its hub reference (`TaskService.findHubCopy`). `muteAlerts` travels as `Task.alertsMutedBy`,
  in an async job's payload and in `ParentRun` (so a resumed run stays muted); muted alerts are
  kept on the run as `metadata.mutedAlerts`, apart from the real ones.
- **Export** strips the local identifier from `hub` steps.
- **CLI:** `hub install --separate-copies`, `hub update workflow --accept-breaking`,
  `workflow uninstall --yes` (asks when other workflows or apps use it).
- **Tests:** `tests/hub/HubSubworkflows.test.ts` (end to end on a folder hub). The "found
  again after reinstall" case is covered through the notes and `findHubCopy`; a full parent run
  isn't.
