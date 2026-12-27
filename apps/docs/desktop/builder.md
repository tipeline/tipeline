# Workflow Builder

The Workflow Builder is the visual editor for creating and editing automation workflows. It lets you compose a workflow's actions and variables without writing YAML by hand, though it also exposes the raw YAML if you prefer to edit it directly.

## Opening the Builder

- **New workflow:** click **New Workflow** on the Workflows page (or on Home), give it a name, then click **Build** on its overview.
- **Existing workflow:** open it and click **Build** (⌘B).

<Shot name="workflow-builder" alt="The workflow builder: the action library on the left, the workflow's steps in the middle and its variables on the right" />

## Layout

The builder has three columns:

**Actions** (left): the action library, grouped by kind (AI, Browser, Database, File, …) with a count for each group. Search it with ⌘F.

**Steps** (middle): the workflow's steps in the order they run. Each row shows the step's group and name, and under it the one setting that tells it apart from similar steps: the first line of a query or script, the file or URL, or the sub-workflow it runs. A step you've given a **Name** (at the top of its settings) shows that name instead, with its group and action on the line under it. Steps inside an **If** or a loop are indented under it. Drag a row by its handle to move it. Click a row to edit its settings. The **⋮** menu on each row can also **Edit**, **Duplicate**, **Disable** or **Delete** the step.

**Variables** (right): the workflow's variables, each with its type and how many steps use it, and the global variables below them. Click **+** to add a variable.

The top bar has the workflow's name, **Design** and **YAML** views, undo and redo, **Save** and **Test Run**.

## Adding Actions

Find the action in the library on the left, by opening its group or by searching, then either:

- drag it onto the steps, to the place where it should run, or
- add it as the last step: double-click it, click the **+** that appears when you point at it, or press Enter on a search result.

The step's settings open as soon as it's added. Fill them in, then close the dialog.

## Connecting Actions

Use the **Destination** field of any action to capture its result into a variable. Then reference that variable in a later action's parameters:

- Type `{{ variableName }}` in a text field to inject the value as a string
- Type `{= variableName =}` to pass the raw value (objects, arrays, browser handles)

Typing `{{` or `{=` lists the workflow's variables (↑/↓ to choose, Enter or Tab to insert), and the **{}** button inserts one from a menu. When you leave the field, references are highlighted; one that names a variable the workflow doesn't have gets a red underline, since it would silently resolve to an empty value. App builder bindings work the same way.

Some fields hold a value rather than text: a Run Script step's context, a sub-workflow's props, Set Variable's value, request params and body, and an app's workflow inputs. Picking a variable as the whole value of one of these inserts `{= variableName =}`, so the step gets the real list, object or number. Inside other text it inserts `{{ variableName }}`. If one of these fields holds only `{{ variableName }}` and that variable is a list, object, number or true/false, you'll see an amber note, because the step would get text. Click **Use {= variableName =}** to fix it.

## YAML Editor

Switch to the **YAML view** to edit the workflow source directly. The visual form and the YAML editor stay in sync; both are live views of the same underlying source. Changes in either one are immediately reflected in the other.

## Running from the Builder

Click **Test Run** (⌘↵) to run the workflow in the [debugger](/desktop/pipelines#debug-mode), including changes you haven't saved yet. Run it all at once or one step at a time, and see each step's result and the workflow's variables as it goes. **Exit** (Esc) takes you back to the builder.

## Saving

Click **Save** (⌘S) to save the workflow. Schedules, apps, the CLI and the Assistant use the saved version, so changes you haven't saved only affect a **Test Run**.

## Undo and Redo

**⌘Z** undoes your last change in the builder and **⇧⌘Z** redoes it. The arrow buttons next to Save do the same. Changes saved together count as one step, so a burst of edits undoes at once. Inside a text field or the YAML editor, ⌘Z undoes typing in that field instead.

Undo history lasts while the builder is open. For anything older, use the workflow's Versions tab.

## Versions

Each save keeps a copy of the workflow. Open the workflow's **Versions** tab to see them, newest first. Each version shows when it was saved, what saved it (an edit, a hub update, a reload from file, a backup restore) and what changed: steps added or removed, steps edited, variables or details changed. Saves a couple of minutes apart count as one version.

Pick a version to see it in one of three views:

- **Changes**: what changed from the version before it, line by line.
- **Compared to now**: what restoring it would change. Lines marked + come back, lines marked − go away.
- **YAML**: the whole workflow as it was saved.

Click **Restore** to put it back. Restoring saves it as a new version, so the version it replaced stays in the list and you can switch back. A version that uses a plugin which is no longer installed can't be restored until the plugin is back.

Every version from the last 30 days is kept. Older ones are thinned to the last one of each day. Deleting the workflow moves its versions to the [Trash](./trash.md) with it. Apps keep versions too: see [App versions](/apps#versions).
