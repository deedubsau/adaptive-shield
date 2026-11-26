$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content -Raw -LiteralPath (Join-Path $repoRoot 'extension/manifest.json') | ConvertFrom-Json
$package = Get-Content -Raw -LiteralPath (Join-Path $repoRoot 'package.json') | ConvertFrom-Json
if ($manifest.version -ne $package.version -or $manifest.version -notmatch '^\d+\.\d+\.\d+$') {
    throw 'Package and manifest must share a three-part numeric version.'
}
$distPath = Join-Path $repoRoot 'dist'
New-Item -ItemType Directory -Path $distPath -Force | Out-Null
$zipName = "adaptive-shield-$($manifest.version).zip"
$zipPath = Join-Path $distPath $zipName
$sources = [ordered]@{}
foreach ($file in @('manifest.json', 'policy-shared.js', 'learning-core.js', 'main-world.js',
    'isolated-bridge.js', 'service-worker.js', 'popup.html', 'popup.css', 'popup.js', 'rules/baseline.json')) {
    $sources[$file] = Join-Path $repoRoot ('extension/' + $file)
}
foreach ($file in @('LICENSE', 'NOTICE.md', 'PRIVACY.md')) {
    $sources[$file] = Join-Path $repoRoot $file
}
foreach ($source in $sources.Values) {
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Missing package input: $source" }
}
Add-Type -AssemblyName System.IO.Compression
$stream = [System.IO.File]::Open($zipPath, [System.IO.FileMode]::Create)
$archive = [System.IO.Compression.ZipArchive]::new($stream, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($entryName in $sources.Keys) {
        $entry = $archive.CreateEntry($entryName, [System.IO.Compression.CompressionLevel]::Optimal)
        $entry.LastWriteTime = [DateTimeOffset]::new(2026, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
        $output = $entry.Open()
        try {
            $bytes = [System.IO.File]::ReadAllBytes($sources[$entryName])
            $output.Write($bytes, 0, $bytes.Length)
        } finally { $output.Dispose() }
    }
} finally { $archive.Dispose(); $stream.Dispose() }

# Read every entry back and compare bytes with its source before publishing.
$archive = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
try {
    if ($archive.Entries.Count -ne $sources.Count) { throw 'ZIP entry count mismatch.' }
    foreach ($entry in $archive.Entries) {
        if (-not $sources.Contains($entry.FullName)) { throw 'Unexpected ZIP entry.' }
        $inputStream = $entry.Open()
        $memory = [System.IO.MemoryStream]::new()
        try {
            $inputStream.CopyTo($memory)
            $actual = [Convert]::ToBase64String($memory.ToArray())
            $expected = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($sources[$entry.FullName]))
            if ($actual -cne $expected) { throw "ZIP content mismatch: $($entry.FullName)" }
        } finally { $inputStream.Dispose(); $memory.Dispose() }
    }
} finally { $archive.Dispose() }
$hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath ($zipPath + '.sha256') -Value ("$hash  $zipName") -Encoding utf8NoBOM
Write-Output "Verified $($sources.Count) ZIP entries: $zipPath"
