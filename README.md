<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-light.svg">
    <img src="assets/logo-dark.svg" alt="Tipeline" height="56">
  </picture>
</p>

<p align="center">
  <strong>Workflow automation and orchestration you can run on your own machine.</strong><br>
  Build workflows visually or as YAML, put apps on top of them, and ask for them in plain language.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-blue" alt="License: Apache 2.0"></a>
  <img src="https://img.shields.io/badge/node-24-339933" alt="Node 24">
  <a href="https://scorecard.dev/viewer/?uri=github.com/tipeline/tipeline"><img src="https://api.scorecard.dev/projects/github.com/tipeline/tipeline/badge" alt="OpenSSF Scorecard"></a>
  <a href="https://www.bestpractices.dev/projects/17958"><img src="https://www.bestpractices.dev/projects/17958/badge" alt="OpenSSF Best Practices"></a>
</p>

---

## What is Tipeline?

Tipeline runs automation workflows: open a browser and fill a form, read a PDF, call an API,
query a database, send an email, run a script over SSH, and chain the results together. A
workflow is one plain YAML file that runs the same way from the Desktop app, the CLI, a
schedule, an app or the Assistant.

- **30+ action groups**: browser automation, AI prompts, HTTP, SSH, email, OCR, PDF,
  spreadsheets, databases, files and more. Add more with plugins from
  [Tipeline Hub](https://hub.tipeline.com).
- **Flow control**: loops, conditions, sub-workflows, approvals and schedules.
- **Resume and debug**: resume a failed run from the step that failed, or step through it.
- **Apps**: dashboards, forms and tools on top of your workflows, with no front end to write.
- **Assistant**: ask in plain language; it finds the right workflow and runs it once you
  confirm, or drafts a new one. Claude and other MCP clients can use your workflows too.
- **Runs locally**: your data stays on your machine. Share with a team through Tipeline Server.

## Get Tipeline

- **Desktop app**: download the installer from the
  [latest release](https://github.com/tipeline/tipeline/releases/latest) (macOS, Apple silicon).
- **CLI**: `npm i -g @tipeline/cli --allow-scripts=better-sqlite3` (Node 24), then
  `tipeline start`.

See the [installation guide](https://tipeline.com/guide/installation) and the
[quick start](https://tipeline.com/guide/quick-start). Full documentation is at
[tipeline.com](https://tipeline.com).

## What's in this repository

| Path | What it is |
|---|---|
| [`apps/core`](apps/core) | The engine that runs workflows and stores runs |
| [`apps/desktop`](apps/desktop) | Electron + Vue desktop app |
| [`apps/cli`](apps/cli) | The `tipeline` command-line tool |
| [`apps/server`](apps/server) | Tipeline Server: multi-user gateway in front of a Core |
| [`apps/mobile`](apps/mobile) | Phone app, a client of Tipeline Server |
| [`apps/docs`](apps/docs) | The documentation site |
| [`packages/*`](packages) | Shared schemas, types, utilities, translations, the Assistant and the Server client |
| [`examples`](examples) | Example workflows, apps and plugins |

## Run from source

```bash
nvm use        # Node 24
npm install
npm run build
npm -w apps/desktop run dev   # Desktop app (starts Core for you)
```

Run the tests with `npm test`. The
[developer setup guide](https://tipeline.com/internals/setup) has the details, including the CLI.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Everyone signs the
[Contributor License Agreement](CLA.md) once, through a bot on their first pull request. If
you contribute for your employer, your company also signs the
[Corporate CLA](CLA-CORPORATE.md).

## License and trademarks

Tipeline is open source under the [Apache License 2.0](LICENSE).
Copyright © 2022-2026 José Daniel Estrada Guzmán. See [NOTICE](NOTICE).

"Tipeline" and the Tipeline logo are trademarks of José Daniel Estrada Guzmán and are not covered by
the Apache License. You are welcome to fork the code, but a modified version you distribute
needs its own name. See the [trademark policy](TRADEMARKS.md) for what you can do without
asking.
