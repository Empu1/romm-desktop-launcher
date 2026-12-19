# Publishing RomM Desktop Launcher (Windows x64)

## One-time setup

1. Extract this handoff ZIP, then commit its source to the default branch of
   `Empu1/romm-desktop-launcher`, including the hidden `.github` directory.
   Start from a clean checkout. Don't commit your local `.env`, tokens,
   cache, saves, `node_modules` or the bundled runtime.
2. Make the repository public and allow GitHub Actions to run. The workflow
   needs its built-in `GITHUB_TOKEN` to have `contents: write`. No personal
   access token or additional secret is required.
3. Existing installs need the new bootstrap **once**: extract the full
   portable release into a new folder or, with the old launcher closed,
   unpack it into the existing launcher folder to keep the existing
   `.env` and relative cache paths. Don't transfer your personal `.env`
   with the handoff. Always open the original `Launch RomM.bat`.

## Every release

1. On GitHub open **Releases → Draft a new release**. Create a stable tag such
   as `v1.0.1` pointing to the commit to ship, with these workflow files on it.
   Publish it as a normal release, not a prerelease.
2. Watch **Actions**. After the run succeeds, the release will have a full
   portable ZIP for first-time installs and `app-update.zip` for existing installs.
   The release form does not need any manually attached ZIP.
3. Close and reopen the launcher to check for an update. If GitHub is offline
   or the asset is still building, it opens the installed version and checks
   again on a later launch. The package version is derived from the git tag
   during packaging. Publish a new, higher version for each new build.

The updater uses GitHub's HTTPS API and validates the download against the
size and SHA-256 digest shown by GitHub for that asset. This is not an
independent signature: protect release and workflow write access. The update
installs the app in a separate folder and leaves the base launcher, settings,
ROM cache and RetroArch saves in place. If an updated server cannot start, the
launcher falls back to the last working version. The automatic package does not
replace the bootstrap; future changes to that bootstrap require the full ZIP.

If your repository uses [immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases),
the publish-first flow cannot add assets. Leave immutability off for this
workflow, or attach the packages to a draft before publishing by a separate
process. To skip the update check for one startup, use
"Launch RomM.bat" -SkipUpdate from a command prompt. The local update log
is .romm-updates/update.log. Retained versions occupy disk space in that folder.
