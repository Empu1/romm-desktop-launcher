
param([switch]$SkipUpdate)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.Net.Http

$Repo = 'Empu1/romm-desktop-launcher'
$ReleaseApi = [Uri]"https://api.github.com/repos/$Repo/releases/latest"
$UpdateAsset = 'RomM-Desktop-Launcher-win-x64.zip'
$LocalPort = 4173
$HealthUri = [Uri]"http://127.0.0.1:$LocalPort/api/launcher-health"
$MaxZipBytes = 160MB
$MaxUnpackedBytes = 512MB

function Parse-Version([string]$Text) {
    if ($Text -cnotmatch '^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$') {
        throw 'Expected a stable version in X.Y.Z format.'
    }
    [Version]::Parse($Text)
}

function Read-AppVersion([string]$Directory) {
    $pkg = Get-Content -LiteralPath (Join-Path $Directory 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    [void](Parse-Version ([string]$pkg.version))
    [string]$pkg.version
}

function Read-BoundedStream($Source, $Destination, [long]$Limit, $Cancellation) {
    $buffer = New-Object byte[] (64KB)
    [long]$total = 0
    while ($true) {
        $n = $Source.ReadAsync($buffer, 0, $buffer.Length, $Cancellation).GetAwaiter().GetResult()
        if ($n -eq 0) { break }
        $total += $n
        if ($total -gt $Limit) { throw 'Response is larger than the allowed size.' }
        $Destination.Write($buffer, 0, $n)
    }
    $total
}

function Assert-DownloadUri([Uri]$Address, [string]$HostName) {
    if (!$Address.IsAbsoluteUri -or $Address.Scheme -cne 'https' -or $Address.Port -ne 443 -or $Address.UserInfo -or
        $Address.IdnHost -ine $HostName) { throw 'Untrusted GitHub download address.' }
}

function Read-GitHub($Client, [Uri]$Address, $Destination, [long]$Limit, [int]$Seconds, [switch]$Asset) {
    $cancel = [Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds($Seconds))
    try {
        for ($i = 0; $i -lt 5; $i++) {
            if ($i -eq 0) {
                $expected = if ($Asset) {'github.com'} else {'api.github.com'}
                Assert-DownloadUri $Address $expected
            } else {
                if (!$Asset -or $Address.IdnHost -notin @('release-assets.githubusercontent.com','objects.githubusercontent.com','github-releases.githubusercontent.com')) {
                    throw 'Unexpected GitHub redirect.'
                }
                Assert-DownloadUri $Address $Address.IdnHost
            }
            $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Get, $Address)
            $response = $null
            try {
                $request.Headers.UserAgent.ParseAdd('RomM-Desktop-Launcher-Updater/1.0')
                if (!$Asset) { $request.Headers.Accept.ParseAdd('application/vnd.github+json') }
                $response = $Client.SendAsync($request, [Net.Http.HttpCompletionOption]::ResponseHeadersRead, $cancel.Token).GetAwaiter().GetResult()
                $status = [int]$response.StatusCode
                if ($status -in @(301,302,303,307,308) -and $response.Headers.Location) {
                    $Address = [Uri]::new($Address, $response.Headers.Location)
                    continue
                }
                if (!$response.IsSuccessStatusCode) { throw "GitHub returned HTTP $status." }
                if ($response.Content.Headers.ContentLength -gt $Limit) { throw 'Response exceeds allowed size.' }
                $stream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
                try { return (Read-BoundedStream $stream $Destination $Limit $cancel.Token) }
                finally { $stream.Dispose() }
            } finally {
                if ($response) { $response.Dispose() }
                $request.Dispose()
            }
        }
        throw 'Too many GitHub redirects.'
    } finally { $cancel.Dispose() }
}

function New-DownloadClient {
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseCookies = $false
    [Net.Http.HttpClient]::new($handler)
}

function Get-UpdateInfo($Client, [string]$Current) {
    $mem = [IO.MemoryStream]::new()
    try {
        [void](Read-GitHub $Client $ReleaseApi $mem 2MB 4)
        $release = [Text.Encoding]::UTF8.GetString($mem.ToArray()) | ConvertFrom-Json
    } finally { $mem.Dispose() }
    if ($release.draft -or $release.prerelease -or ([string]$release.tag_name) -cnotmatch '^v([0-9]+\.[0-9]+\.[0-9]+)$') { return }
    $candidate = $Matches[1]
    if ((Parse-Version $candidate) -le (Parse-Version $Current)) { return }
    $assets = @($release.assets | Where-Object { $_.name -ceq $UpdateAsset -and $_.state -ceq 'uploaded' })
    if ($assets.Count -eq 0) { return } # workflow may still be building
    if ($assets.Count -ne 1) { throw 'GitHub returned ambiguous update assets.' }
    $asset = $assets[0]
    if (([string]$asset.digest) -cnotmatch '^sha256:([0-9a-f]{64})$') { throw 'GitHub asset is missing a valid SHA-256 digest.' }
    $digest = $Matches[1]
    $size = [long]$asset.size
    if ($size -lt 1 -or $size -gt $MaxZipBytes) { throw 'Update archive size is out of bounds.' }
    $url = [Uri]([string]$asset.browser_download_url)
    Assert-DownloadUri $url 'github.com'
    $assetPath = "/$Repo/releases/download/v$candidate/$UpdateAsset"
    if ($url.AbsolutePath -ine $assetPath -or $url.Query -or $url.Fragment) { throw 'Update asset is not the expected release file.' }
    @{ Version = $candidate; Digest = $digest; Size = $size; Url = $url }
}

function Confirm-UpdateBytes([string]$ArchivePath, $Info) {
    if ((Get-Item -LiteralPath $ArchivePath).Length -ne $Info.Size) { throw 'Update size does not match GitHub release metadata.' }
    if ((Get-FileHash -LiteralPath $ArchivePath -Algorithm SHA256).Hash -ine $Info.Digest) { throw 'Update digest does not match GitHub release metadata.' }
}

function Get-PayloadEntryName([string]$Name) {
    $relative = $Name.Replace('\','/')
    $directory = $relative.EndsWith('/')
    if ($directory) { $relative = $relative.Substring(0, $relative.Length - 1) }
    if ($relative.Length -gt 230) { throw 'Update ZIP path is too long.' }
    foreach ($segment in $relative.Split('/')) {
        if (!$segment -or $segment -eq '.' -or $segment -eq '..' -or $segment -match '[\x00-\x1f<>:"|?*]' -or $segment -match '[. ]$' -or
            $segment -match '^(?i:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?: *\.|$)') {
            throw 'Update ZIP has an unsafe path.'
        }
        if ($segment -ieq '.env' -or $segment -ieq '.git') { throw 'Update ZIP contains a non-app entry.' }
    }
    # These come with the portable ZIP for fresh installs, not staged updates.
    if (!$directory -and $relative -cin @('Launch RomM.bat','scripts/start-launcher.ps1','README.txt')) {
        return @{ Relative = $relative; IsDirectory = $false; BootstrapOnly = $true }
    }
    if ($relative -notmatch '^(?:package(?:-lock)?\.json|index\.js|server\.js|runtime/(?:node\.exe|LICENSE\.txt)|runtime|(?:lib|public|node_modules)(?:/.*)?)$') {
        throw 'Update ZIP includes a file outside the app payload.'
    }
    @{ Relative = $relative; IsDirectory = $directory; BootstrapOnly = $false }
}

function Expand-SafePayload([string]$ZipPath, [string]$Target, [string]$ExpectedVersion) {
    if (Test-Path -LiteralPath $Target) { throw 'Update staging folder already exists.' }
    $targetRoot = [IO.Path]::GetFullPath($Target) + [IO.Path]::DirectorySeparatorChar
    $archive = [IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
        if ($archive.Entries.Count -lt 1 -or $archive.Entries.Count -gt 20000) { throw 'Wrong number of ZIP entries.' }
        $entries = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
        [long]$total = 0
        foreach ($entry in $archive.Entries) {
            $name = Get-PayloadEntryName $entry.FullName
            $attributeProp = $entry.PSObject.Properties['ExternalAttributes']
            if ($attributeProp) {
                $attributes = [int]$attributeProp.Value
                if (($attributes -band 0x400) -or ((($attributes -shr 16) -band 0xf000) -eq 0xa000)) { throw 'ZIP links are forbidden.' }
            }
            $total += $entry.Length
            if ($total -gt $MaxUnpackedBytes) { throw 'Expanded ZIP exceeds the allowed size.' }
            if ($entries.ContainsKey($name.Relative)) { throw 'ZIP contains duplicate paths.' }
            $dest = [IO.Path]::GetFullPath([IO.Path]::Combine($Target, $name.Relative.Replace('/', [IO.Path]::DirectorySeparatorChar)))
            if (!$dest.StartsWith($targetRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'ZIP destination escapes the staging directory.' }
            $entries.Add($name.Relative, @{Entry=$entry; Name=$name; Destination=$dest})
        }
        foreach ($key in @('package.json','package-lock.json','server.js','index.js','runtime/node.exe','public/index.html')) {
            if (!$entries.ContainsKey($key) -or $entries[$key].Name.IsDirectory -or $entries[$key].Entry.Length -le 0) { throw "Update ZIP is missing $key." }
        }
        foreach ($folder in @('lib','node_modules')) {
            if (!($entries.Keys | Where-Object { $_.StartsWith("$folder/", [StringComparison]::OrdinalIgnoreCase) })) { throw "Update ZIP is missing $folder." }
        }
        [void][IO.Directory]::CreateDirectory($Target)
        foreach ($item in $entries.Values) {
            if ($item.Name.BootstrapOnly) { continue }
            if ($item.Name.IsDirectory) {
                if ($item.Entry.Length -ne 0) { throw 'A ZIP directory entry contains bytes.' }
                [void][IO.Directory]::CreateDirectory($item.Destination)
                continue
            }
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($item.Destination))
            $entryStream = $item.Entry.Open()
            try {
                $output = [IO.File]::Open($item.Destination, 'CreateNew', 'Write', 'None')
                try {
                    if ((Read-BoundedStream $entryStream $output $item.Entry.Length ([Threading.CancellationToken]::None)) -ne $item.Entry.Length) {
                        throw 'ZIP entry size mismatch.'
                    }
                } finally { $output.Dispose() }
            } finally { $entryStream.Dispose() }
        }
        if ((Read-AppVersion $Target) -cne $ExpectedVersion) { throw 'Update version does not match the published tag.' }
    } finally { $archive.Dispose() }
}

function Remove-FreshStage([string]$StateDir, [string]$Name) {
    # Only clean a fresh version created during this invocation, never the data root or prior versions.
    if ($Name -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]{32}$') { return }
    $parent = [IO.Path]::GetFullPath($StateDir)
    $candidate = [IO.Path]::GetFullPath((Join-Path $parent $Name))
    if ([IO.Path]::GetDirectoryName($candidate) -ine $parent -or !(Test-Path -LiteralPath $candidate -PathType Container)) { return }
    try {
        $resolved = (Resolve-Path -LiteralPath $candidate).ProviderPath
        if ($resolved -ine $candidate) { return }
        $pending = [Collections.Generic.Stack[string]]::new()
        $pending.Push($resolved)
        while ($pending.Count) {
            $dir = Get-Item -LiteralPath $pending.Pop() -Force
            if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { return }
            foreach ($entry in Get-ChildItem -LiteralPath $dir.FullName -Force) {
                if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { return }
                if ($entry.PSIsContainer) { $pending.Push($entry.FullName) }
            }
        }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    } catch {}
}

function Register-Update($Client, $Info, [string]$StateDir) {
    $id = [Guid]::NewGuid().ToString('N')
    $pending = Join-Path $StateDir "download-$id.zip"
    $name = "$($Info.Version)-$id"
    $target = Join-Path $StateDir $name
    try {
        $file = [IO.File]::Open($pending, 'CreateNew', 'Write', 'None')
        try {
            if ((Read-GitHub $Client $Info.Url $file $Info.Size 45 -Asset) -ne $Info.Size) { throw 'Update download is incomplete.' }
        } finally { $file.Dispose() }
        Confirm-UpdateBytes $pending $Info
        Expand-SafePayload $pending $target $Info.Version
        @{ Name=$name; Directory=$target; Version=$Info.Version }
    } catch {
        Remove-FreshStage $StateDir $name
        throw
    } finally {
        if ([IO.File]::Exists($pending)) { [IO.File]::Delete($pending) }
    }
}

function Read-LocalHealth {
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseProxy = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $cancel = [Threading.CancellationTokenSource]::new([TimeSpan]::FromMilliseconds(450))
    try {
        $response = $client.GetAsync($HealthUri, [Net.Http.HttpCompletionOption]::ResponseHeadersRead, $cancel.Token).GetAwaiter().GetResult()
        try {
            if (!$response.IsSuccessStatusCode) { return }
            $mem = [IO.MemoryStream]::new()
            try {
                $stream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
                try { [void](Read-BoundedStream $stream $mem 1024 $cancel.Token) }
                finally { $stream.Dispose() }
                $result = [Text.Encoding]::UTF8.GetString($mem.ToArray()) | ConvertFrom-Json
                [void](Parse-Version ([string]$result.version))
                if ($result.app -ceq 'romm-desktop-launcher' -and [int]$result.pid -gt 0) { return $result }
            } finally { $mem.Dispose() }
        } finally { $response.Dispose() }
    } catch {} finally { $cancel.Dispose(); $client.Dispose() }
}

function Test-LocalPort {
    $tcp = [Net.Sockets.TcpClient]::new()
    try { return ($tcp.ConnectAsync('127.0.0.1', $LocalPort).Wait(350) -and $tcp.Connected) }
    catch { return $false }
    finally { $tcp.Dispose() }
}

function Get-Node([string]$Directory) {
    $node = Join-Path $Directory 'runtime\node.exe'
    if (Test-Path -LiteralPath $node -PathType Leaf) { return $node }
    (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
}

function Start-AppProcess($App, [string]$HomeDirectory, [switch]$OpenOnly) {
    $server = Join-Path $App.Directory 'server.js'
    if (!(Test-Path -LiteralPath $server -PathType Leaf)) { throw 'Launcher is missing server.js.' }
    $oldHome = [Environment]::GetEnvironmentVariable('ROMM_LAUNCHER_HOME')
    $oldProbe = [Environment]::GetEnvironmentVariable('ROMM_LAUNCHER_PROBE')
    try {
        [Environment]::SetEnvironmentVariable('ROMM_LAUNCHER_HOME', $HomeDirectory)
        [Environment]::SetEnvironmentVariable('ROMM_LAUNCHER_PROBE', '1')
        $flag = if ($OpenOnly) {'--open-browser-only'} else {'--no-browser'}
        $arguments = @(('"' + $server + '"'), $flag)
        Start-Process -FilePath (Get-Node $App.Directory) -ArgumentList $arguments -WorkingDirectory $HomeDirectory -WindowStyle Hidden -PassThru
    } finally {
        [Environment]::SetEnvironmentVariable('ROMM_LAUNCHER_HOME', $oldHome)
        [Environment]::SetEnvironmentVariable('ROMM_LAUNCHER_PROBE', $oldProbe)
    }
}

function Start-AndCheck($App, [string]$HomeDirectory) {
    $child = Start-AppProcess $App $HomeDirectory
    $ready = $false
    try {
        $deadline = [Diagnostics.Stopwatch]::StartNew()
        while ($deadline.Elapsed.TotalSeconds -lt 8 -and !$child.HasExited) {
            $health = Read-LocalHealth
            if ($health -and [int]$health.pid -eq $child.Id -and [string]$health.version -ceq $App.Version -and !$child.HasExited) {
                $ready = $true
                return $child
            }
            Start-Sleep -Milliseconds 160
        }
        throw "Launcher $($App.Version) did not pass the startup check."
    } finally {
        if (!$ready -and !$child.HasExited) {
            $child.Kill()
            [void]$child.WaitForExit(2000)
        }
    }
}

function Find-InstalledApp([string]$StateDir, [string]$Name) {
    if ($Name -cnotmatch '^((?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8}))-[0-9a-f]{32}$') { return }
    $expected = $Matches[1]
    $dir = Join-Path $StateDir $Name
    $item = Get-Item -LiteralPath $dir -ErrorAction SilentlyContinue
    if (!$item -or !$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return }
    if (!(Test-Path -LiteralPath (Join-Path $dir 'runtime\node.exe') -PathType Leaf)) { return }
    if ((Read-AppVersion $dir) -cne $expected) { return }
    @{ Name=$Name; Directory=$dir; Version=$expected }
}

function Write-Selection([string]$StateDir, $App, $Previous) {
    $currentPath = Join-Path $StateDir 'selection.json'
    $tempPath = Join-Path $StateDir ("selection-$([Guid]::NewGuid().ToString('N')).json")
    $backupPath = Join-Path $StateDir ("selection-backup-$([Guid]::NewGuid().ToString('N')).json")
    $body = @{ current=$App.Name; previous=$Previous.Name } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($tempPath, $body, [Text.UTF8Encoding]::new($false))
    try {
        if ([IO.File]::Exists($currentPath)) { [IO.File]::Replace($tempPath, $currentPath, $backupPath) }
        else { [IO.File]::Move($tempPath, $currentPath) }
    } finally {
        if ([IO.File]::Exists($tempPath)) { [IO.File]::Delete($tempPath) }
        if ([IO.File]::Exists($backupPath)) { [IO.File]::Delete($backupPath) }
    }
}

function Write-UpdateLog([string]$StateDir, [string]$Message) {
    try {
        $log = Join-Path $StateDir 'update.log'
        $prefix = [DateTime]::Now.ToString('s')
        [IO.File]::AppendAllText($log, "$prefix $Message" + [Environment]::NewLine)
    } catch {}
}

function Start-Launcher([string]$HomeDirectory, [switch]$Offline) {
    $HomeDirectory = [IO.Path]::GetFullPath($HomeDirectory)
    $baseline = @{Name=''; Directory=$HomeDirectory; Version=(Read-AppVersion $HomeDirectory)}
    $stateDir = Join-Path $HomeDirectory '.romm-updates'
    $lock = [Threading.Mutex]::new($false, 'Local\RomMDesktopLauncher_4173_Bootstrap_v1')
    $locked = $false
    try {
        try { $locked = $lock.WaitOne([TimeSpan]::FromSeconds(65)) } catch [Threading.AbandonedMutexException] { $locked = $true }
        if (!$locked) { throw 'Another launcher startup is already in progress.' }

        $selection = $null
        $current = $baseline
        $previous = $null
        if (!(Test-Path -LiteralPath $stateDir)) { [void][IO.Directory]::CreateDirectory($stateDir) }
        if ((Get-Item -LiteralPath $stateDir).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe update state folder.' }
        $selectionPath = Join-Path $stateDir 'selection.json'
        if (Test-Path -LiteralPath $selectionPath -PathType Leaf) {
            try {
                $selection = Get-Content -LiteralPath $selectionPath -Raw -Encoding UTF8 | ConvertFrom-Json
                $found = Find-InstalledApp $stateDir ([string]$selection.current)
                if ($found -and (Parse-Version $found.Version) -ge (Parse-Version $baseline.Version)) { $current = $found }
                $previous = Find-InstalledApp $stateDir ([string]$selection.previous)
            } catch { Write-UpdateLog $stateDir 'Could not read previous version selection.' }
        }
        if (Read-LocalHealth) {
            [void](Start-AppProcess $current $HomeDirectory -OpenOnly)
            return
        }

        if (Test-LocalPort) { throw 'Port 4173 is occupied. Close the previous launcher or whichever app is using that port, then retry.' }

        $candidate = $null
        if (!$Offline) {
            $client = New-DownloadClient
            try {
                $update = Get-UpdateInfo $client $current.Version
                if ($update) { $candidate = Register-Update $client $update $stateDir }
            } catch { Write-UpdateLog $stateDir "Skipped update: $($_.Exception.Message)" }
            finally { $client.Dispose() }
        }
        if ($candidate) {
            $child = $null
            $adopted = $false
            try {
                $child = Start-AndCheck $candidate $HomeDirectory
                Write-Selection $stateDir $candidate $current
                $adopted = $true
                Write-UpdateLog $stateDir "Activated launcher $($candidate.Version)."
            } catch {
                Write-UpdateLog $stateDir "Update not activated: $($_.Exception.Message)"
                if ($child -and !$child.HasExited) {
                    $child.Kill()
                    [void]$child.WaitForExit(2000)
                }
                if (!$child -or $child.HasExited) { Remove-FreshStage $stateDir $candidate.Name }
            }
            if ($adopted) {
                [void](Start-AppProcess $candidate $HomeDirectory -OpenOnly)
                return
            }
        }
        $attempted = @{}
        foreach ($version in @($current, $previous, $baseline)) {
            if (!$version -or $attempted.ContainsKey($version.Directory)) { continue }
            $attempted[$version.Directory] = $true
            try { [void](Start-AndCheck $version $HomeDirectory) }
            catch { Write-UpdateLog $stateDir "Startup failed: $($_.Exception.Message)"; continue }
            if ($version.Directory -ne $current.Directory) {
                try { Write-Selection $stateDir $version $null } catch { Write-UpdateLog $stateDir 'Could not persist the rollback selection.' }
            }
            [void](Start-AppProcess $version $HomeDirectory -OpenOnly)
            return
        }
        throw 'No installed launcher version passed the startup check. See .romm-updates\update.log.'
    } finally {
        if ($locked) { $lock.ReleaseMutex() }
        $lock.Dispose()
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    # Set TLS on this process only for inbox Windows PowerShell/.NET Framework.
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Start-Launcher (Split-Path -Parent $PSScriptRoot) -Offline:$SkipUpdate
}
