# Organization policy

An organization can set rules for Tipeline once and deploy them to every computer: which hubs
and plugins are allowed, what workflows may do, whether updates install by themselves, and
whether the Assistant is on. Desktop, the CLI and the Server all follow the same file, and
people using Tipeline can see the rules but can't change them.

## Where the file goes

| Operating system | Path |
|---|---|
| macOS | `/Library/Application Support/Tipeline/policy.json` |
| Windows | `%ProgramData%\Tipeline\policy.json` |
| Linux | `/etc/tipeline/policy.json` |

Put it there with your device management tool (a configuration profile's file payload, Intune,
Ansible, …) or by hand. On macOS and Linux the file **and its folder** must belong to `root` and
must not be writable by anyone else:

```sh
sudo mkdir -p "/Library/Application Support/Tipeline"
sudo cp policy.json "/Library/Application Support/Tipeline/policy.json"
sudo chown root:wheel "/Library/Application Support/Tipeline" "/Library/Application Support/Tipeline/policy.json"
sudo chmod 755 "/Library/Application Support/Tipeline"
sudo chmod 644 "/Library/Application Support/Tipeline/policy.json"
```

Tipeline reads it again within a few seconds of a change; nothing needs restarting.

::: warning A broken policy closes things, it doesn't open them
If the file isn't valid JSON, has a setting Tipeline doesn't know, or can be changed by users,
Tipeline applies the **strict policy** until it's fixed: no hubs, no plugins, no workflows that
run programs, reach servers, change files or run add-on code, no automatic updates and no
Assistant. **Settings → Organization** and `tipeline policy` say what's wrong.
:::

## What you can set

Every setting is optional. A setting you leave out isn't restricted.

```json
{
  "hubs": { "allow": ["https://hub.tipeline.com"], "requireSigned": true },
  "plugins": {
    "allow": ["tipeline/*"],
    "deny": ["tipeline/drush"],
    "allowUndeclared": false,
    "allowPrograms": false,
    "maxFiles": "workflow",
    "allowAnyNetwork": false
  },
  "workflows": { "deny": ["programs", "remote"] },
  "updates": { "automatic": false },
  "assistant": { "enabled": false }
}
```

| Setting | What it does |
|---|---|
| `hubs.allow` | The only hubs Tipeline may add, install from and check: their addresses, or folder paths for folder hubs. |
| `hubs.requireSigned` | Only hubs with a signing key, so every item is checked against it. |
| `plugins.allow` | The only plugins that may be installed or turned on, by key: `tipeline/gmail`, or `tipeline/*` for every plugin from the Tipeline Hub. |
| `plugins.deny` | Plugins that may never be installed or turned on. |
| `plugins.allowUndeclared` | `false`: refuse plugins that don't declare their [permissions](/hub/plugins#permissions). |
| `plugins.allowPrograms` | `false`: refuse plugins that run programs on the computer. |
| `plugins.maxFiles` | The widest file access a plugin may declare: `false` (none), `"workflow"` (files workflows point it to), `"read"` or `"write"` (anywhere). |
| `plugins.allowAnyNetwork` | `false`: refuse plugins that declare they connect to any address. |
| `workflows.deny` | What workflows may not do, by the capabilities Tipeline shows on each workflow: `programs` (run programs), `remote` (servers and databases), `files.write`, `files.read`, `network.send`, `addon` (plugin steps), `script`. |
| `updates.automatic` | `false`: no item updates by itself; every update waits for someone to review it. |
| `assistant.enabled` | `false`: the Assistant and the AI tools (including the MCP endpoint other AI apps use) are off. |

## Where it applies

- **Installing:** adding a hub, installing or updating anything from one, installing a workflow
  from a file, and turning a plugin on are refused with the rule that blocked them.
- **Running:** every step is checked as it runs, so a workflow saved before a rule changed
  stops at the first step the policy doesn't allow.
- **Updates and the Assistant:** checked each time.

To see the policy in force: **Settings → Organization** in Desktop, or `tipeline policy`.

## On a Tipeline Server

A Server follows the policy file on the machine it runs on. Its roles add one rule of their own:
only admins can save workflows that run programs or connect to servers and databases. See
[roles](/server/#roles).
