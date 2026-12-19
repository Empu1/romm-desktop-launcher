# Build two flat Windows x64 launcher ZIPs from a prepared checkout.
# Run "npm ci --omit=dev --ignore-scripts" before packaging.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Tag,
    [Parameter(Mandatory)][string]$NodeExecutable,
    [Parameter(Mandatory)][string]$NodeLicense,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][DateTimeOffset]$SourceDate
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($Tag -cnotmatch '^v(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$') {
    throw 'The release tag must be a stable version such as v1.0.1.'
}

$version = $Tag.Substring(1)
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).ProviderPath
$outDir = [IO.Path]::GetFullPath($OutputDirectory)
[void][IO.Directory]::CreateDirectory($outDir)
$portableZip = Join-Path $outDir 'RomM-Desktop-Launcher-win-x64.zip'
$updateZip = Join-Path $outDir 'app-update.zip'
if ((Test-Path -LiteralPath $portableZip) -or (Test-Path -LiteralPath $updateZip)) {
    throw 'Output ZIP already exists. Use an empty output directory.'
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$members = [System.Collections.Generic.SortedDictionary[string,object]]::new([StringComparer]::Ordinal)
$portableMembers = [ordered]@{
    'Launch RomM.bat' = Join-Path $root 'Launch RomM.bat'
    'scripts/start-launcher.ps1' = Join-Path $root 'scripts/start-launcher.ps1'
}
if (Test-Path -LiteralPath (Join-Path $root 'README.txt') -PathType Leaf) {
    $portableMembers['README.txt'] = Join-Path $root 'README.txt'
}

function Get-PlainFile([string]$Path) {
    $f = Get-Item -LiteralPath $Path -Force
    if ($f.PSIsContainer -or (($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
        throw "Expected a regular file: $Path"
    }
    return $f
}

foreach ($name in ('index.js', 'server.js', 'package.json', 'package-lock.json')) {
    $members.Add($name, (Get-PlainFile (Join-Path $root $name)).FullName)
}
foreach ($folder in ('lib', 'public', 'node_modules')) {
    $dir = Get-Item -LiteralPath (Join-Path $root $folder) -Force
    if (!$dir.PSIsContainer -or (($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
        throw "Expected a regular directory: $folder"
    }
    $pending = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $pending.Push($dir)
    while ($pending.Count -gt 0) {
        foreach ($child in (Get-ChildItem -LiteralPath $pending.Pop().FullName -Force)) {
            # These trees are code/assets only; do not distribute local config or credentials.
            if ($child.Name -match '^\.env(?:\.|$)|^\.npmrc$|^\.git$') {
                throw "Unexpected configuration file in packaged tree: $($child.Name)"
            }
            if (($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "Reparse point is not allowed in a release: $($child.FullName)"
            }
            if ($child.PSIsContainer) { $pending.Push($child); continue }
            $relative = [IO.Path]::GetRelativePath($root, $child.FullName).Replace('\', '/')
            $members.Add($relative, $child.FullName)
        }
    }
}
$members.Add('runtime/node.exe', (Get-PlainFile $NodeExecutable).FullName)
$members.Add('runtime/LICENSE.txt', (Get-PlainFile $NodeLicense).FullName)
foreach ($key in $portableMembers.Keys) {
    [void](Get-PlainFile $portableMembers[$key])
}

$pkg = Get-Content -LiteralPath $members['package.json'] -Raw | ConvertFrom-Json -AsHashtable
$lock = Get-Content -LiteralPath $members['package-lock.json'] -Raw | ConvertFrom-Json -AsHashtable
if (!$lock.Contains('packages') -or !$lock.packages.Contains('')) { throw 'Unsupported package-lock.json format.' }
$pkg['version'] = $version
$lock['version'] = $version
$lock['packages']['']['version'] = $version
$jsonEntries = @{
    'package.json' = ($pkg | ConvertTo-Json -Depth 100) + [char]10
    'package-lock.json' = ($lock | ConvertTo-Json -Depth 100) + [char]10
}
$utf8 = [Text.UTF8Encoding]::new($false)
# Use the tagged commit time so archives reflect the source date, not the runner clock.
$entryTime = $SourceDate.ToUniversalTime()
if ($entryTime.Year -lt 1980 -or $entryTime.Year -gt 2107) { throw 'Invalid ZIP timestamp.' }

function Write-LauncherArchive([string]$Path, [bool]$IncludeBootstrap) {
    $archive = [IO.Compression.ZipFile]::Open($Path, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($kv in $members.GetEnumerator()) {
            $entry = $archive.CreateEntry($kv.Key, [IO.Compression.CompressionLevel]::Optimal)
            $entry.LastWriteTime = $entryTime
            $destination = $entry.Open()
            try {
                if ($jsonEntries.ContainsKey($kv.Key)) {
                    $bytes = $utf8.GetBytes($jsonEntries[$kv.Key])
                    $destination.Write($bytes, 0, $bytes.Length)
                } else {
                    $source = [IO.File]::OpenRead($kv.Value)
                    try { $source.CopyTo($destination) } finally { $source.Dispose() }
                }
            } finally { $destination.Dispose() }
        }
        if ($IncludeBootstrap) {
            foreach ($name in $portableMembers.Keys) {
                $entry = $archive.CreateEntry($name, [IO.Compression.CompressionLevel]::Optimal)
                $entry.LastWriteTime = $entryTime
                $destination = $entry.Open()
                try {
                    $source = [IO.File]::OpenRead($portableMembers[$name])
                    try { $source.CopyTo($destination) } finally { $source.Dispose() }
                } finally { $destination.Dispose() }
            }
        }
    } finally { $archive.Dispose() }
}

Write-LauncherArchive $portableZip $true
Write-LauncherArchive $updateZip $false

foreach ($file in ($portableZip, $updateZip)) {
    $artifact = Get-Item -LiteralPath $file
    $sha = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    Write-Output "$($artifact.Name): $($artifact.Length) bytes, sha256:$sha"
}

