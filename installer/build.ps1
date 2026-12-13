<#
    Builds the Windows server: one executable with the server and the web app inside it, and the
    installer that puts it on a machine.

    The executable carries its own copy of Node, so a machine it is installed on needs neither
    Node.js nor this source tree. The installer is per user and needs no administrator.

    Usage:  .\installer\build.ps1
            .\installer\build.ps1 -SkipApp -WebDir C:\build\dist
            .\installer\build.ps1 -StageDir C:\temp\tuvo-build -DistributionDir C:\Tuvo\distribution
#>
param(
    [switch]$SkipApp,
    [string]$StageDir = (Join-Path $env:TEMP "tuvo-server-build-$PID"),
    [string]$DistributionDir = (Join-Path $PSScriptRoot '..\distribution'),
    [string]$WebDir = (Join-Path $PSScriptRoot '..\dist')
)

$ErrorActionPreference = 'Stop'
# npm and node write progress to stderr, which PowerShell 7.3 and later would otherwise treat as
# a failing command halfway through a build that is going fine.
if (Test-Path variable:PSNativeCommandUseErrorActionPreference) { $PSNativeCommandUseErrorActionPreference = $false }
Set-Location (Split-Path -Parent $PSScriptRoot)

function Step($text) { Write-Host "==> $text" -ForegroundColor Cyan }
function Note($text) { Write-Host "    $text" }

$stageRoot = [System.IO.Path]::GetFullPath($StageDir)
if (Test-Path $stageRoot) {
    throw "Staging directory already exists and will be preserved: $stageRoot. Choose a new -StageDir."
}
$work = Join-Path $stageRoot 'win'
$out = Join-Path $stageRoot 'installer'
$distribution = [System.IO.Path]::GetFullPath($DistributionDir)
New-Item -ItemType Directory -Force -Path $work, $out | Out-Null

function Write-Text([string]$path, [string]$text) {
    [System.IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))
}

if (-not $SkipApp) {
    Step 'Building the web app'
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'The web build failed.' }
}

Step 'Bundling the server'
& (Join-Path (Get-Location) 'node_modules\.bin\esbuild.cmd') server/desktop.ts `
    --bundle --platform=node --format=cjs --log-level=warning --outfile="$work\server.cjs"
if ($LASTEXITCODE -ne 0) { throw 'The server bundle failed.' }

# The web app travels inside the executable as its assets. The manifest names them, and its stamp
# identifies the build, so a new build unpacks beside the old one instead of into it. The stamp is
# the server's bundle *and* the web app's index, because a build that only changes the interface
# leaves the server byte for byte identical: stamped by the server alone, such a build would find
# the previous app already unpacked and go on serving the old pages.
Step 'Packing the web app into the executable'
$distRoot = [System.IO.Path]::GetFullPath($WebDir)
$webFiles = @(Get-ChildItem $distRoot -Recurse -File |
    ForEach-Object { $_.FullName.Substring($distRoot.Length + 1).Replace('\', '/') } |
    Sort-Object)
if (-not (Test-Path (Join-Path $distRoot 'index.html'))) { throw "The web app was not found in $distRoot." }

# The installer carries both the web app's update metadata and the APK it offers. Check that
# they describe the version in package.json before either is packed into the executable.
$version = (Get-Content 'package.json' -Raw | ConvertFrom-Json).version
$productVersionText = Get-Content 'shared\productVersion.ts' -Raw
$productVersion = [regex]::Match($productVersionText, 'TUVO_PRODUCT_VERSION\s*=\s*"([^"]+)"').Groups[1].Value
if ($productVersion -ne $version) { throw "shared/productVersion.ts says $productVersion but package.json says $version." }
$updatePath = Join-Path $distRoot 'tuvo-update.json'
if (-not (Test-Path $updatePath)) { throw "The update manifest was not found at $updatePath." }
$updateVersion = (Get-Content $updatePath -Raw | ConvertFrom-Json).version
if ($updateVersion -ne $version) {
    throw "The update manifest says $updateVersion but package.json says $version. Rebuild the web app before packaging the server."
}

$apkPath = Join-Path $distRoot 'tuvo.apk'
if (-not (Test-Path $apkPath)) { throw "The update APK was not found at $apkPath." }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$apkZip = [System.IO.Compression.ZipFile]::OpenRead($apkPath)
try {
    $entry = $apkZip.GetEntry('assets/public/tuvo-update.json')
    if (-not $entry) { throw 'The update APK has no version manifest in its assets.' }
    $reader = New-Object System.IO.StreamReader($entry.Open())
    try { $apkVersion = ($reader.ReadToEnd() | ConvertFrom-Json).version } finally { $reader.Dispose() }
} finally {
    $apkZip.Dispose()
}
if ($apkVersion -ne $version) {
    throw "The update APK says $apkVersion but package.json says $version. Rebuild the APK before packaging the server."
}
# The TV shows the APK's label in its app list. A stale APK with the same version number can
# otherwise enter a TUVO MSI and install the old brand, so read the label when the Android SDK
# is available. A server-only build machine without the SDK still gets the version check.
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } elseif ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
$aapt = $null
$buildTools = Join-Path $sdk 'build-tools'
if (Test-Path $buildTools) {
    $newestTools = Get-ChildItem $buildTools -Directory | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
    if ($newestTools) {
        $candidate = Join-Path $newestTools.FullName 'aapt.exe'
        if (Test-Path $candidate) { $aapt = $candidate }
    }
}
if ($aapt) {
    $badging = (& $aapt dump badging $apkPath 2>$null) -join "`n"
    $label = [regex]::Match($badging, "application-label:'([^']+)'").Groups[1].Value
    if ($label -ne 'TUVO') {
        throw "The update APK is labelled '$label', not TUVO. Rebuild the APK before packaging the server."
    }
    Note 'Update APK is labelled TUVO'
} else {
    Note 'The Android SDK was not found; the update APK label was not checked.'
}
Note "Web app and APK both report $version"

$serverHash = (Get-FileHash "$work\server.cjs" -Algorithm SHA256).Hash.Substring(0, 12)
$webHash = (Get-FileHash (Join-Path $distRoot 'index.html') -Algorithm SHA256).Hash.Substring(0, 8)
$stamp = "$serverHash-$webHash"
Write-Text "$work\app-manifest.json" ((@{ files = $webFiles; stamp = $stamp }) | ConvertTo-Json -Depth 3)

$assets = @{ 'app-manifest.json' = "$work\app-manifest.json" }
foreach ($file in $webFiles) { $assets[$file] = Join-Path $distRoot $file }
Write-Text "$work\sea-config.json" ((@{
    main                         = "$work\server.cjs"
    output                       = "$work\sea-prep.blob"
    disableExperimentalSEAWarning = $true
    assets                       = $assets
}) | ConvertTo-Json -Depth 5)

Step 'Making the executable'
& node --experimental-sea-config "$work\sea-config.json"
if ($LASTEXITCODE -ne 0) { throw 'The single-file build failed.' }

$exe = Join-Path $out 'Tuvo Server.exe'
Copy-Item (Get-Command node).Source $exe -Force
& (Join-Path (Get-Location) 'node_modules\.bin\postject.cmd') $exe NODE_SEA_BLOB "$work\sea-prep.blob" `
    --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
if ($LASTEXITCODE -ne 0) { throw 'The server could not be attached to the executable.' }

Step 'Staging the installer files'
Copy-Item 'Tuvo Server.vbs' (Join-Path $out 'Tuvo Server.vbs') -Force
New-Item -ItemType Directory -Force -Path (Join-Path $out 'tray') | Out-Null
Copy-Item 'tray\tuvo.ps1' (Join-Path $out 'tray\tuvo.ps1') -Force
Copy-Item 'tray\tuvo-tray.ico' (Join-Path $out 'tray\tuvo-tray.ico') -Force
Copy-Item 'tray\tuvo-update.ps1' (Join-Path $out 'tray\tuvo-update.ps1') -Force

Step 'Building the installer'
$wix = (Get-Command wix.exe -ErrorAction SilentlyContinue)
if (-not $wix) { $wix = Join-Path $env:USERPROFILE '.dotnet\tools\wix.exe' } else { $wix = $wix.Source }
if (-not (Test-Path $wix)) { throw 'The WiX Toolset was not found. Install it with: dotnet tool install --global wix' }
$msi = Join-Path $out 'Tuvo Server.msi'
& $wix build 'installer\tuvo.wxs' -arch x64 -d "Version=$version" -d "SourceDir=$out\" -o $msi
if ($LASTEXITCODE -ne 0) { throw 'The installer could not be built.' }

Note "Server:    $exe ($([Math]::Round((Get-Item $exe).Length / 1MB, 1)) MB)"
Note "Installer: $msi ($([Math]::Round((Get-Item $msi).Length / 1MB, 1)) MB)"
Note 'Both are unsigned, so Windows SmartScreen asks before running them the first time.'

$permanentMsi = Join-Path $distribution ("Tuvo-Server-v$version.msi")
if (Test-Path $permanentMsi) {
    throw "A distribution artifact already exists and was not overwritten: $permanentMsi. Choose another -DistributionDir."
}
New-Item -ItemType Directory -Force -Path $distribution | Out-Null
Copy-Item -LiteralPath $msi -Destination $permanentMsi
Note "Permanent copy: $permanentMsi"
