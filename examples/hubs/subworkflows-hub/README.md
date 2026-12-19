# Sub-workflows example hub

A local-folder hub with two workflows, for trying workflows that call other workflows from
their hub:

| Item | What it does |
|---|---|
| **Site Status** (`site-status`) | Runs Site Summary as a step with `hub: site-summary`, then shows what it returned. |
| **Site Summary** (`site-summary`) | Takes `site`, returns `summary`, and raises a warning alert each time it runs. |
| **Site Checker** app (`site-checker`) | Runs both workflows (`workflows: { status: { hub: site-status }, summary: { hub: site-summary } }`) and shows what each returned. |

`updates/site-summary-1.1.0-breaking.yml` is a later Site Summary that renames its output
`summary` to `report`, which breaks Site Status. `publish.mjs` switches the hub between the
two versions.

Use a copy, so switching versions doesn't change files in the repo:

```bash
cp -R examples/hubs/subworkflows-hub /tmp/subworkflows-hub
```

The commands below use `/tmp/subworkflows-hub`. If your hub points at this folder in the repo
instead, run `publish.mjs` here, and run it once more with no argument when you're done so
`hub.json` is back as committed.

## 1. Add the hub

Desktop: **Settings → Hubs → Add hub**, type **Local folder**, folder `/tmp/subworkflows-hub`.
Or: `tipeline hub add "Example Hub" local_folder /tmp/subworkflows-hub`.

## 2. Install the parent

**Hub → Workflows → Site Status → Install.** The install dialog lists **Workflows it uses:
Site Summary, Installed with it**. After the install, both are under Workflows.

To see linking instead, start with neither workflow installed and the hub on 1.0.0 (no
`breaking`):

1. **Workflows → Install** and pick `workflows/site-summary.yml` (a file install, not the hub).
   Don't edit it: only an unchanged copy can be linked.
2. **Hub → Workflows → Site Status → Install.** The dialog says **Site Summary: Your installed
   copy, linked to this hub**, with a box **Install separate copies instead of linking…**.
3. Leave the box clear and install: you still have one Site Summary, and its Overview now says
   it's from the hub. Tick the box instead and you get a second Site Summary from the hub,
   and your file copy stays as it was.

## 3. Run it

Run **Site Status** with any site. Its run shows the summary and the alert Site Summary
raised, and the alert appears in **Needs you** (it's the same alert each run, so later runs
count up instead of adding new ones). Dismiss it to see the next run bring it back.

To try muting: open the step in the builder, turn on **Mute alerts**, save and run again. No
alert is raised; the run page says *Not raised (alerts muted by Site Status)*, and the alert
step returns `"mutedBy": "Site Status"`.

Open the Site Status step in the builder: it says *From the hub: site-summary*.

## 4. A breaking update is held

```bash
node /tmp/subworkflows-hub/publish.mjs breaking
```

Check the hub: **Settings → Hubs**, the refresh button (*Check now*) on its card, or
**Check for updates** on Site Summary's Overview, or `tipeline hub check`. Site Summary 1.1.0 isn't installed:
**Updates** says it would break Site Status, and **Review update** names the step and
*output "summary" is gone*. **Install 1.1.0 anyway** installs it; then Site Status gets a
warning on its Overview, its step and in the workflows list, and its runs fail to read the
output. To go back: `node /tmp/subworkflows-hub/publish.mjs`, delete Site Summary, install
it again from the hub.

## 5. An edited copy

Edit Site Summary in the builder (change its description) and save. Site Status's Overview
now says *Uses a modified copy of Site Summary*.

## 6. Removing the child

Delete **Site Summary**. The delete dialog names Site Status. Run Site Status: it fails with
*"Site Status" needs "Site Summary" from hub "Example Hub". Install it again from the Hub, or
restore it from the Trash.* Install Site Summary again from the hub (it gets a new identifier)
and run Site Status: it works without being edited.

## 7. An app that uses hub workflows

Start with neither workflow installed (or with them installed from this hub: the app then
reuses them). **Hub → Apps → Site Checker → Install.** Afterwards Site Status and Site
Summary are under Workflows, once each. Open the app and press **Check**: it shows what
both returned.

Then do step 4 again: **Updates** names Site Checker as well as Site Status, because the app
reads Site Summary's `summary` output too.

## CLI only

```bash
tipeline hub install workflow <hubId> site-status       # prints "Also installs …" or "Links …"
tipeline workflow exec <site-status id> --var site=example.org -v
node /tmp/subworkflows-hub/publish.mjs breaking && tipeline hub check <hubId>
tipeline hub updates                                     # names the step and what it misses
tipeline hub update workflow <site-summary id>           # refused; add --accept-breaking to install
tipeline workflow uninstall <site-summary id>            # names Site Status, asks first
```

Run `node publish.mjs` (no argument) after changing a file here, so `hub.json` has the new
checksums.
