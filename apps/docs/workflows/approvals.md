# Approvals

A workflow can stop and wait for a person with the
[`approval.request`](/actions/approval) action. The run is saved as **Awaiting approval**;
once someone decides:

- **Approved** — the run continues from that step, which returns the decision (`approved`,
  `comment`, `decidedBy`, `decidedAt`).
- **Rejected** — the run ends as **Canceled** right there: the following steps never run, and
  the run shows who rejected it and why. A request rejected by its timeout ends the same way.
  To handle rejections yourself (notify the requester, record it…), set `onReject: continue`:
  the step then returns the decision and the workflow checks `decision.approved`.

```yaml
- group: approval
  name: request
  params:
    title: 'Refund order {{ orderId }}?'
    onReject: continue
  destination: decision
- group: flow
  name: ifConditional
  params:
    firstOperand: '{{ decision.approved }}'
    compareAs: boolean
    operator: isFalse
    actions:
      - group: system
        name: message
        params:
          text: 'Refund rejected by {{ decision.decidedBy }}: {{ decision.comment }}'
```

## What happens while a run waits

A waiting run is saved in run history, not kept in memory. When the run reaches
`approval.request`, it stores the request on the run and marks the step and the run as
**Awaiting approval**. The run then stops and frees its worker. Nothing runs while it waits,
and it survives Core restarting or the computer turning off.

Once someone decides, Core starts the run again from its saved state:

- it uses the **copy of the workflow saved when the run started**, so editing the workflow
  while a run waits doesn't change that run;
- it restores the run's variables, who started it, and the parent run or app it came from;
- it goes through the workflow again but **skips every step that already completed**, so
  nothing before the approval runs twice. The `approval.request` step finds the decision and
  returns it, and the run carries on from there.

Because of this, approvals need run history. They fail in runs that aren't saved: a
workflow run from a file, or an app runnable with `persist: false`.

## Approvals in sub-workflows

By default, [`subtask.exec`](/actions/subtask) waits for the sub-workflow to finish before
the parent goes on. A sub-workflow the parent waits for can't wait for an approval, because
the parent would have to wait too. `approval.request` fails there with an error that says so.

You can do either of these instead:

- **Put the approval in the parent workflow**, before the `subtask.exec` step. Do this when
  the parent needs the sub-workflow's `outputs`.
- **Start the sub-workflow with `async: true`.** The parent doesn't wait: it goes on right
  away, and the sub-workflow becomes a run of its own that can wait for its approval. Start it
  by `identifier`, not `path`, because a sub-workflow started from a file isn't saved. You
  can't use `outputs` with `async: true`.

```yaml
- group: subtask
  name: exec
  params:
    identifier: pay-invoice # contains an approval.request step
    async: true
    props:
      invoiceNumber: '{{ invoiceNumber }}'
```

## Open connections after the approval

A run waiting for approval keeps its variables, but not live ones: an SSH or database
connection, a browser, an image, audio or video. These can't be saved, so they come back
empty when the run continues — the run may even continue after Core has restarted. Put the
steps that open them (`ssh.connect`, `database.connect`, `browser.launch`…) **after** the
`approval.request` step. Variables of these types that are still empty when the run waits
are fine: they stay empty until a step fills them.

If a run can't continue after the decision (for example, its saved copy of the workflow
can't be read), it ends as **Failed** with the reason, instead of staying **Running**.

## Deciding

Decide from:

- the **Approvals** page in the sidebar: **Waiting** lists every waiting run (the sidebar
  badge shows how many you can decide), **Decided** is the history of who approved or
  rejected what, when and with which comment, including automatic decisions. New requests
  show a notification — a system notification when Tipeline isn't in front — and clicking it
  opens the page. Home's **Needs you** list shows the ones waiting for you;
- the workflow's **Runs** tab (Approve / Reject on the run); or
- an `approvals` component in an app, which lists pending approvals of the app's workflows
  with an optional comment. Apps can only see and decide runs of workflows they declare.

## Timeouts

With a `timeout` (`30m`, `48h`, `2d`, `1w`), a request nobody decides in time is decided
automatically — rejected, or approved with `onTimeout: approve` — and the decision has
`decidedBy: timeout`. Core checks every 30 seconds, and catches up on requests that expired
while it was stopped:

```yaml
- group: approval
  name: request
  params:
    title: 'Pay invoice {{ invoiceNumber }}?'
    timeout: 48h
    onTimeout: reject
  destination: decision
```

See [Apps → Approvals](/apps#approvals) for approvals inside an app: the `approvals`
component and what a runnable does while its run waits (`onPaused`).

## Who can approve on a server

On a server workspace every decision is recorded under the signed-in user's email (an app
decision as `ed@acme.com (app:Expenses)`) and written to the audit log as
`approval.approve` / `approval.reject`. Who may decide:

| `approvers` on the request | Who can decide |
|---|---|
| not set | editors and admins who can see the workflow |
| roles, e.g. `[editor]` | that role and the roles above it |
| emails, e.g. `[finance@acme.com]` | those users — even viewers, e.g. a manager who only approves |

Admins can always decide. Runs of private workflows owned by someone else don't appear.

**Four-eyes rule** — add `allowSelfApproval: false` and the person who started the run
(directly or through an app) can't decide it, admins included; the request shows "started
by …" and someone else has to decide. It's off by default so a single-person server isn't
left with requests nobody can approve. Runs started by a schedule or webhook have no
requester, so anyone allowed by `approvers` can decide them.
Everyone else sees the request with a note saying who can decide it. The badge and
notifications count only requests you can decide.

```yaml
- group: approval
  name: request
  params:
    title: 'Pay invoice {{ invoiceNumber }}?'
    approvers: [admin, finance@acme.com]
    allowSelfApproval: false
  destination: decision
```

On the local workspace there are no users, so `approvers` is shown but not enforced, and
`allowSelfApproval` has no effect.
