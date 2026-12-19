<!-- AUTO-GENERATED: Do not edit manually. Run `npm run generate` to regenerate. -->

# Subtask Actions

## General

### `exec`

Runs a child task inline and waits for it to finish before the parent continues.

Provide either `identifier` (a task stored in the database) or `path` (a YAML/JSON file path).
Use `props` to inject parent variable values into the child's named variables before it runs.
Use `outputs` to pull named child variables back into the parent pipeline after it finishes.
Database-backed tasks (`identifier`) always persist a full pipeline record; file-based tasks
(`path`) never persist.

Set `async: true` to start the child and return immediately instead of waiting. The parent's
next action runs right away while the child keeps executing in the background. `outputs` is
rejected in this mode (there is no result yet to read back), and the child's progress does not
stream live to the parent's run; it only shows up afterwards in pipeline history.
A child that waits for an approval needs `async: true` and `identifier`. A file run
(`path`) isn't saved, so it can't wait.

A workflow published to a hub names the workflows it calls from the same hub with `hub`
(their catalog identifier) instead of `identifier`. Installing it from the hub installs
them too, or reuses the ones already installed, and stores both `hub` and `identifier`.
Runs use `identifier`, so nothing is downloaded at run time. If that workflow was
removed and installed again, the run finds it by `hub`. Installing such a file from disk
works once the workflow it names is installed from a hub.

Set `muteAlerts: true` to keep the child (and everything it runs) from raising or
resolving alerts; the parent decides what to raise from the outputs. The child's run
still lists each alert it would have raised. Emails the child sends aren't affected:
for those, a child takes an input such as `notify`.

**Returns:** `true` when the subtask completes successfully.

| Parameter | Type | Required | Default | Description |
|-----------|------|:--------:|---------|-------------|
| `identifier` | string |  | — | Identifier of the child task to execute. |
| `path` | string |  | — | File path to the child task definition (alternative to identifier). |
| `hub` | string |  | — | Catalog identifier of a workflow on the same hub, for workflows published to a hub. Installing from the hub installs or reuses that workflow and sets identifier. Choosing another workflow clears it. |
| `props` | Record&lt;string, any&gt; |  | — | Key-value pairs passed as input variables to the child task. |
| `outputs` | Record&lt;string, any&gt; |  | — | Mapping of child task output variable names to local variable names. |
| `async` | boolean |  | — | Run the child task in the background without waiting for it to finish. The parent continues immediately. Cannot be combined with outputs, since the child has not produced a result yet when the parent moves on. Needed when the child waits for an approval (use identifier: a file run is not saved, so it cannot wait). |
| `muteAlerts` | boolean |  | — | Keep the child task (and the workflows it runs) from raising or resolving alerts. Its run notes each alert it would have raised. Emails it sends are not affected. |

```yaml
# Run a named subtask, inject a prop, map child outputs to parent variables
- group: subtask
  name: exec
  params:
    identifier: generate-pdf-report
    props:
      invoiceId: '{{ currentInvoiceId }}'
    outputs:
      parentReportPath: reportPath   # parent ← child
```
