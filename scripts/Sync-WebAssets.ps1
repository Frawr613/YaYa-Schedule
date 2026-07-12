[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string[]]$Destination,

    [switch]$CheckOnly
)

$ErrorActionPreference = "Stop"

$repositoryRoot = Split-Path -Parent $PSScriptRoot
$sourceRoot = Join-Path $repositoryRoot "YayaScheduleClean\Web"
$assetPaths = @(
    "app-layers.js",
    "state-persistence.js",
    "app.js",
    "index.html",
    "manifest.webmanifest",
    "motion-system.js",
    "platform-bridge.js",
    "preview.html",
    "styles.css",
    "sw.js",
    "theme-modules.js",
    "ui-modules.js",
    "icons\icon-cartoon.png",
    "icons\icon-minimal.png",
    "icons\icon-transparent.png"
)

if (-not (Test-Path -LiteralPath $sourceRoot -PathType Container)) {
    throw "Canonical Web source was not found: $sourceRoot"
}

$canonicalRoot = [IO.Path]::GetFullPath($sourceRoot).TrimEnd('\', '/')

foreach ($destinationPath in $Destination) {
    $targetRoot = [IO.Path]::GetFullPath($destinationPath).TrimEnd('\', '/')
    if ($targetRoot.Equals($canonicalRoot, [StringComparison]::OrdinalIgnoreCase) -or
        $targetRoot.StartsWith("$canonicalRoot\", [StringComparison]::OrdinalIgnoreCase)) {
        throw "Destination must stay outside the canonical Web source: $targetRoot"
    }

    if (-not (Test-Path -LiteralPath $targetRoot -PathType Container)) {
        if ($CheckOnly) {
            throw "Web asset destination was not found: $targetRoot"
        }
        New-Item -ItemType Directory -Force -Path $targetRoot | Out-Null
    }

    foreach ($relativePath in $assetPaths) {
        $sourcePath = Join-Path $canonicalRoot $relativePath
        $targetPath = Join-Path $targetRoot $relativePath
        if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
            throw "Canonical Web asset is missing: $sourcePath"
        }

        if (-not $CheckOnly) {
            $targetDirectory = Split-Path -Parent $targetPath
            if (-not (Test-Path -LiteralPath $targetDirectory -PathType Container)) {
                New-Item -ItemType Directory -Force -Path $targetDirectory | Out-Null
            }
            Copy-Item -LiteralPath $sourcePath -Destination $targetPath -Force
        }

        if (-not (Test-Path -LiteralPath $targetPath -PathType Leaf)) {
            throw "Web asset is missing from destination: $targetPath"
        }

        $sourceHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $sourcePath).Hash
        $targetHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $targetPath).Hash
        if ($sourceHash -ne $targetHash) {
            throw "Web asset differs from canonical source: $relativePath in $targetRoot"
        }
    }

    $mode = if ($CheckOnly) { "verified" } else { "synchronized" }
    Write-Host "Web assets ${mode}: $targetRoot"
}
