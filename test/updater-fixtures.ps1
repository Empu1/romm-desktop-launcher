# Load the shipped updater without running Start-Launcher. Stub only the HTTP
# boundary, so metadata checks, hashing and ZIP staging all use production code.
. (Join-Path $PSScriptRoot '../scripts/start-launcher.ps1')
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Read-GitHub($Client, $Address, $Destination, $Limit, $Seconds, [switch]$Asset) {
    if ($Asset) {
        $body = $Client.Zip
    } else {
        $body = [Text.Encoding]::UTF8.GetBytes(($Client.Release | ConvertTo-Json -Depth 5 -Compress))
    }
    $Destination.Write($body, 0, $body.Length)
    $body.Length
}

# A tiny portable build. The placeholder runtime is never executed.
function New-FixtureZip {
    $stream = [IO.MemoryStream]::new()
    $zip = [IO.Compression.ZipArchive]::new($stream, 'Create')
    try {
        foreach ($path in @('package.json', 'package-lock.json', 'server.js', 'index.js', 'runtime/node.exe',
                            'public/index.html', 'lib/example.js', 'node_modules/example/index.js',
                            'Launch RomM.bat', 'scripts/start-launcher.ps1', 'README.txt')) {
            $writer = [IO.StreamWriter]::new($zip.CreateEntry($path).Open())
            try { $writer.Write('{"version":"1.10.0"}') } finally { $writer.Dispose() }
        }
    } finally { $zip.Dispose() }
    return ,$stream.ToArray()
}

$payload = New-FixtureZip
$hasher = [Security.Cryptography.SHA256]::Create()
try { $digest = [BitConverter]::ToString($hasher.ComputeHash($payload)).Replace('-', '').ToLowerInvariant() }
finally { $hasher.Dispose() }

$cases = [Console]::In.ReadToEnd() | ConvertFrom-Json
$results = foreach ($case in $cases) {
    $client = @{ Release = $case.release; Zip = $payload }
    if ($case.stage) {
        $asset = $client.Release.assets[0]
        $asset.size = $payload.Length
        if (!$case.corrupt) { $asset.digest = "sha256:$digest" }
    }
    try {
        $info = Get-UpdateInfo $client $case.current
        if (!$info) { @{ skipped = $true } }
        elseif ($case.stage) { Register-Update $client $info $case.stage }
        else { @{ version = $info.Version; size = $info.Size; digest = $info.Digest; url = $info.Url.AbsoluteUri } }
    } catch {
        @{ error = $_.Exception.Message }
    }
}
ConvertTo-Json -InputObject @($results) -Compress
