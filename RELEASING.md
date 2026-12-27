# Releasing Tipeline

Everything ships on one version: Desktop 0.4.0 contains Core 0.4.0, and CLI 0.4.0 installs Core 0.4.0.

## Make a release

`main` only takes pull requests: no direct pushes or force pushes, and every commit must be signed. That holds for admins too.

Every release follows these steps, with no exceptions. First, check whether it changes the database:
`git diff --name-only origin/main..dev | grep migrations`. If it does, do what
[Database migrations](#database-migrations) says before step 1.

1. Branch `release/v0.4.0` from `dev` and set the version: `npm run version:set -- 0.4.0`, then commit it and push the branch.
2. Open a pull request from `release/v0.4.0` into `main` and merge it with **Create a merge commit**. Then pull `main`, tag the merge commit `v0.4.0` and push the tag. The workflow refuses a commit that isn't tagged with its own version.
3. Publish it, one of two ways:
   - **GitHub Actions:** run the **Release** workflow from the Actions tab. It tests, builds the Apple Silicon and Intel installers and creates a draft release. Tick **Also publish the packages to npm** if this release includes them. Free, since the repo is public.
   - **By hand:** `npm run build`, then `npm run publish:npm` (add `-- --dry-run` to see what would go out), then `npm -w apps/desktop run build -- --publish always` on your Mac. That signs, notarizes and uploads the installers to a draft release named `v<version>` (see [Mac signing](#mac-signing)). It only builds for the kind of Mac it runs on: an Apple Silicon Mac makes an Apple Silicon installer. Installers also land in `apps/desktop/release/<version>/`.
4. Check the draft on GitHub, and publish it. Before publishing, make sure its `latest-mac.yml` has `minimumSystemVersion: 22.0.0` (see [Minimum macOS](#minimum-macos)), and that there's only one draft, tagged `v<version>`: electron-builder's parallel uploads have made a second draft with a stray file and an `untagged-…` tag.
5. Merge `main` back into `dev`, so `dev` has the version commit.

Use a regular merge into `main`, not a squash, or `dev` and `main` stop sharing history and the next merge conflicts.

For an npm-only release, `npm run release:npm -- 0.4.0` (from a clean `dev`) does steps 1, 2, the by-hand build and publish, and 5 in one go, stopping at the first step that fails. It opens and merges the pull request itself, so it needs the GitHub CLI, logged in (`gh auth login`).

A publish that fails halfway can be rerun: versions already on npm are skipped.

## Fix a released version

1. Branch `hotfix/…` from `main`, and merge it into `main` with a pull request.
2. Release it as above, starting at step 2.
3. Merge `main` back into `dev` straight away, or the next release can bring the bug back.

The very first npm publish has to be by hand, since trusted publishing can only be set up on packages that exist. After that, add the Release workflow as a trusted publisher on npmjs.com for each package.

## Mac signing

Mac builds are signed with the Developer ID certificate (team `F97738449T`) and notarized by Apple, so macOS opens them without warnings and auto-update can install new versions. An unsigned build can't update itself: anyone on one reinstalls by hand once.

**Building on your Mac** needs:

- The **Developer ID Application** certificate and its private key in the login keychain. Check with `security find-identity -v -p codesigning`. If it's listed but not valid, import Apple's [Developer ID - G2](https://www.apple.com/certificateauthority/) certificate.
- Notarization credentials: `xcrun notarytool store-credentials tipeline-notary --apple-id <Apple ID> --team-id F97738449T` once, then `export APPLE_KEYCHAIN_PROFILE="tipeline-notary"` in `~/.zshrc`.
- For `--publish always`: `GH_TOKEN`, a fine-grained GitHub token with **Contents: Read and write** on this repo.

The build log should say `notarization successful`, and `spctl -a -t exec -vv <path>/Tipeline.app` should say `source=Notarized Developer ID`. If it says `skipped macOS notarization`, the terminal didn't have `APPLE_KEYCHAIN_PROFILE`.

**GitHub Actions** needs these repository secrets (Settings → Secrets and variables → Actions); the workflow stops when any is missing:

| Secret | Value |
|---|---|
| `MAC_CERTIFICATE_P12_BASE64` | the certificate exported from Keychain Access as `.p12`, then `base64 -i cert.p12` |
| `MAC_CERTIFICATE_PASSWORD` | the `.p12` password |
| `APPLE_ID` | the Apple ID of the developer account |
| `APPLE_APP_SPECIFIC_PASSWORD` | an [app-specific password](https://account.apple.com) for that Apple ID |
| `APPLE_TEAM_ID` | `F97738449T` |

**Every build you hand to someone needs a new version number,** even a test build. Desktop only replaces a running Core that reports an older version, and it compares just the three numbers, so `0.1.2-test.1` and `0.1.2-test.2` count as the same.

## Immutable releases

Release immutability is on for this repository (Settings → General → Releases). Once a release
is published, its files and tag can't change, and GitHub attaches an attestation people can check
with `gh release verify`. Everything above happens while the release is still a draft, so it
fits: finish the draft (files, `latest-mac.yml`, notes, tag) **before** publishing. A mistake found
after publishing means a new version.

Releases from before immutability (0.5.0 and older) were signed afterwards with the **Sign
release** workflow (Actions tab, give it the tag), which adds a Sigstore signature next to each
file. It can't add files to an immutable release, so new releases don't need it.

## Minimum macOS

Desktop needs macOS 13 or later (Electron 44 dropped macOS 12). `minimumSystemVersion: "13.0"` in
`apps/desktop/electron-builder.json5` makes macOS refuse to open the app on older versions with a
clear message. Auto-update needs one more step that electron-builder doesn't do: add

```yaml
minimumSystemVersion: 22.0.0
```

to the release's `latest-mac.yml` (download it from the draft, edit, upload it again). The
updater compares that against the **Darwin** version (`os.release()`), not the macOS one: macOS 13
is Darwin 22. A Mac below it is then not offered the update, instead of installing an app that
can't start. Raise both numbers together when the minimum changes (macOS 14 = Darwin 23).

## Before the first Windows or Linux build

Plugins are only **isolated by the operating system on macOS** (`sandbox-exec`, see
[organization-trust.md](apps/docs/internals/organization-trust.md), decision 4). On Windows and
Linux they run in a process restricted by Node only: files and programs are enforced, but a
plugin can connect to hosts it didn't declare, and code written to get around Node's checks can.
Before shipping either, decide and do one of:

- **Linux:** run plugin hosts under `bubblewrap` (`bwrap`), listed as a dependency of the Linux
  package, with the same profile rules and the same proxy (`PluginSandbox.ts`,
  `PluginEgressProxy.ts`).
- **Windows:** run them in an AppContainer. Also check there that only Administrators can write
  the organization policy file (`%ProgramData%\Tipeline\policy.json`): Core doesn't read
  Windows ACLs yet (`ownershipProblem` in `OrganizationPolicy.ts` trusts the file there).
- Or ship without it, and say so in the release notes: the Plugins page already says
  "Runs in its own restricted process" there.

`tests/plugin/PluginSandbox.test.ts` is skipped off macOS; add the platform's own tests next to it.

## Database migrations

CLI and Desktop share one Core and one database, and either may be older than the other. A Core refuses a database that has migrations newer than its own, and users then have to update whichever install is behind.

When a version has a new migration:

- **Say what stops working, and get an OK, before anyone runs or releases it.** That includes test
  builds and `npm run test-desktop`: they use the same data as the installed app, which then can't
  open it until it's updated.
- **Open the previous release with the upgraded data** before releasing, with a temporary `HOME`, to
  see what people will see.
- **Put it in the release notes:** older versions can't open the data afterwards, and people who use
  both should update Desktop first, then the CLI.

For the migrations themselves:

- Prefer additive migrations: new tables and new nullable columns.
- Don't rewrite old migrations, and always name new ones with a later timestamp than the newest one.
