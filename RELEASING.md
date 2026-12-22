# Publishing RomM Desktop Launcher (Windows x64)

## One-time setup

1. Keep the repository public so the launcher can fetch the latest release.
   Allow GitHub Actions to run. Only the release job needs `contents: write`
   on the built-in `GITHUB_TOKEN`. No personal token is required.
2. A repository administrator can require all four checks by importing
   [main-ruleset.json](.github/main-ruleset.json) in **Settings → Rules →
   Rulesets → New ruleset → Import a ruleset**. Review the target
   (`refs/heads/main`) and save with **Active** enforcement. Committing the
   JSON alone does not enable the rule. The rule requires the branch to be
   up to date and accepts checks from GitHub Actions only.

## Pull request checks

Pull requests targeting `main` run four read-only jobs. To test locally on
Windows, use Node.js 24, Windows PowerShell 5.1 and PowerShell 7.

```sh
npm ci --ignore-scripts
npm run lint:css
npm test
npx playwright install --only-shell chromium
npm run test:ui
```

- **Stylelint** checks the CSS in the HTML and any stylesheets under `public/`.
- **Node.js** tests search, filters, release numbering and the real updater
  against local fixtures. On Windows it exercises both PowerShell versions.
- **Playwright** checks the painted scrollbars on hover, press and drag
  using a simulated library. No RomM account is needed.
- **Windows ZIP** builds a disposable package using the release script and
  tests a fresh install and staging an update. It publishes nothing.

## Automatic release

Each push to `main` queues a Windows x64 build. Keep **Require a pull
request before merging** enabled on `main` so releases follow PR merges.
Any direct push allowed by a bypass would also trigger a release.
Closing a PR without merging, pushing to another branch or creating a tag
does not publish. The build and release tag use the exact commit from the
push. The workflow skips commits already included in a stable tag.

The next version increments the patch of the highest stable `vX.Y.Z` tag
or the source package version, whichever is higher. For example, after
`v1.0.2` the next merge publishes `v1.0.3`. The build writes this version to
`package.json` and both version fields in `package-lock.json` inside the ZIP.
It does not commit generated changes back to `main`.

The release job installs production dependencies, packages the app and runs
the same ZIP tests as the PR. It uploads `RomM-Desktop-Launcher-win-x64.zip`
to a draft before publishing it as the latest stable release. If the build
fails, check **Actions → Publish Windows launcher**. Before retrying a failed
upload, check for an unfinished draft for that tag. Never overwrite a
published asset.

## Installing and updating

Download the ZIP from the latest release, extract it to a folder and open
`Launch RomM.bat`. Close and reopen the launcher to check for updates.
If GitHub is offline, it opens the installed version and tries again at the
next launch. If you used the old two-ZIP build, extract the current portable
ZIP once with the launcher closed to refresh the bootstrap. Keep your
local `.env` private.

The updater validates the size and SHA-256 digest supplied by GitHub over
HTTPS. Protect release and workflow write access because the digest is not
an independent signature. The updater stages the app separately and
preserves the batch file, bootstrap, README, settings, ROM cache and saves.
If an updated server fails to start, the launcher falls back to the last
working version.

To skip the update check once, run `"Launch RomM.bat" -SkipUpdate` from a
command prompt. The log is in `.romm-updates/update.log`. Retained versions
also occupy disk space in that folder.
