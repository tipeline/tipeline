# Security policy

## Reporting a vulnerability

Please report security problems **privately**, not in a public issue:
[report a vulnerability](https://github.com/tipeline/tipeline/security/advisories/new) (GitHub's
private vulnerability reporting). Only the maintainers see it.

Include what you can: the version (`tipeline --version`, or Settings → About in Desktop), your
operating system, what an attacker could do, and the steps or a workflow, plugin or file that
shows it. We'll confirm we received it, keep you updated while we fix it, and credit you in the
advisory unless you'd rather not be named.

## Supported versions

Fixes go into the latest release. Update to it before reporting, if you can.

| Version | Supported |
|---|---|
| Latest release | Yes |
| Older releases | No |

## What's in scope

This repository: Tipeline Core, Desktop, the CLI, the Server and the shared packages. For example:

- A plugin or a workflow script getting more access than it declared or than its sandbox allows.
- An item from a hub being installed when its signature or checksum doesn't match.
- The organization policy being bypassed by someone without administrator access.
- Secrets readable from Tipeline's database, logs or exports.
- The Server's roles or tokens letting a user do more than their role allows.

What Tipeline protects and what it doesn't is described in the
[security overview](https://tipeline.com/guide/security). Limits listed there under
"What isn't covered yet" are known, but reports that show a practical attack are still welcome.

Problems with items on Tipeline Hub: [tipeline-catalog](https://github.com/tipeline/tipeline-catalog/security/advisories/new).
Problems with the hub website itself: [tipeline-hub](https://github.com/tipeline/tipeline-hub/security/advisories/new).
