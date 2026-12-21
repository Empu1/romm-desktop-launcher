# Publishing RomM Desktop Launcher (Windows x64)

## One-time setup

1. Start from a clean checkout. Don't commit local `.env` files, tokens,
   cache, saves, `node_modules` or the bundled runtime.
2. Make the repository public and allow GitHub Actions to run. The workflow
   needs its built-in `GITHUB_TOKEN` to have `contents: write`. No personal
   access token or additional secret is required.

## Installing the launcher

Download `RomM-Desktop-Launcher-win-x64.zip` from the latest release, extract
it to a folder and open `Launch RomM.bat`. Always use that original batch
file; it checks for new versions on startup. If you tried the old two-ZIP
build, use the new portable ZIP once, with the launcher closed, to refresh
its bootstrap. Don't overwrite or share your local `.env`.

## Every release

1. On GitHub open **Releases → Draft a new release**. Create a stable tag such
   as `v1.0.1` pointing to the commit to ship, with these workflow files on it.
   Publish it as a normal release, not a prerelease.
2. Watch **Actions**. When it succeeds, GitHub attaches one Windows ZIP:
   `RomM-Desktop-Launcher-win-x64.zip`. The same asset serves first-time installs
   and automatic updates. No manual upload is needed.
3. Close and reopen the launcher to check for an update. If GitHub is offline
   or the asset is still building, it opens the installed version and checks
   again on a later launch. The package version is derived from the git tag
   during packaging. Publish a new, higher version for each new build.

The updater uses GitHub's HTTPS API and validates the download against the
size and SHA-256 digest shown by GitHub for that asset. This is not an
independent signature: protect release and workflow write access. The update
installs the app in a separate folder and leaves the base launcher, settings,
ROM cache and RetroArch saves in place. If an updated server cannot start, the
launcher falls back to the last working version. On automatic updates, the
portable ZIP's bootstrap files and README are skipped. To update the bootstrap
itself, extract the full ZIP manually with the launcher closed.

If your repository uses [immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases),
the publish-first flow cannot add assets. Leave immutability off for this
workflow, or attach the ZIP to a draft before publishing by a separate
process. To skip the update check for one startup, use
"Launch RomM.bat" -SkipUpdate from a command prompt. The local update log
is .romm-updates/update.log. Retained versions occupy disk space in that folder.
