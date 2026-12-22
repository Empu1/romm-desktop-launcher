# Called from both the read-only PR check and the post-merge release.
# Use a clean checkout. npm ci replaces node_modules with production packages.
param([Parameter(Mandatory)][string]$Tag)
$ErrorActionPreference = 'Stop'

npm ci --omit=dev --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
node --check server.js
if ($LASTEXITCODE -ne 0) { throw 'server.js failed syntax validation.' }
node --check index.js
if ($LASTEXITCODE -ne 0) { throw 'index.js failed syntax validation.' }
$tokens = $null
$parseErrors = $null
$bootstrap = Join-Path $PWD 'scripts/start-launcher.ps1'
[void][Management.Automation.Language.Parser]::ParseFile($bootstrap, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count -ne 0) { throw ($parseErrors -join [Environment]::NewLine) }
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$nodeVersion = (& $node --version).Trim()
if ($nodeVersion -cne 'v24.24.0') { throw 'Unexpected Node.js version.' }
$license = Join-Path $env:RUNNER_TEMP 'RomM-Node-LICENSE.txt'
Invoke-WebRequest -Uri "https://raw.githubusercontent.com/nodejs/node/$nodeVersion/LICENSE" -OutFile $license -TimeoutSec 30
$sourceEpoch = git log -1 --format=%ct
if ($LASTEXITCODE -ne 0 -or $sourceEpoch -notmatch '^[0-9]+$') { throw 'Could not read the source commit timestamp.' }
$sourceDate = [DateTimeOffset]::FromUnixTimeSeconds([long]$sourceEpoch)
$dist = Join-Path $env:RUNNER_TEMP 'romm-dist'
& './scripts/package-release.ps1' -SourceDate $sourceDate -Tag $Tag -NodeExecutable $node -NodeLicense $license -OutputDirectory $dist

# Check both uses of the same ZIP before it can be published.
. $bootstrap
$zip = Join-Path $dist $UpdateAsset
$clean = Join-Path $env:RUNNER_TEMP 'romm-portable-smoke'
$staged = Join-Path $env:RUNNER_TEMP 'romm-update-smoke'
$version = $Tag.Substring(1)
Expand-Archive -LiteralPath $zip -DestinationPath $clean
if ((Read-AppVersion $clean) -cne $version -or
    !(Test-Path -LiteralPath (Join-Path $clean 'Launch RomM.bat') -PathType Leaf) -or
    !(Test-Path -LiteralPath (Join-Path $clean 'scripts/start-launcher.ps1') -PathType Leaf)) {
  throw 'Portable ZIP is missing its startup files or has the wrong version.'
}
Expand-SafePayload $zip $staged $version
foreach ($file in @('Launch RomM.bat','scripts/start-launcher.ps1','README.txt')) {
  if (Test-Path -LiteralPath (Join-Path $staged $file)) {
    throw "Update staging must not copy $file."
  }
}
if (!(Test-Path -LiteralPath (Join-Path $staged 'public/library.js') -PathType Leaf)) {
  throw 'Update is missing the library script.'
}
$lock = Get-Content -LiteralPath (Join-Path $staged 'package-lock.json') -Raw | ConvertFrom-Json -AsHashtable
if ($lock.version -cne $version -or $lock.packages[''].version -cne $version) {
  throw 'Packaged lockfile version does not match the tag.'
}
foreach ($dev in @('stylelint', '@playwright/test', 'postcss-html')) {
  if (Test-Path -LiteralPath (Join-Path $staged "node_modules/$dev")) {
    throw "Unexpected development dependency in ZIP: $dev"
  }
}
