<#
  Create the public update manifest from already-built artifacts. This writes data only; it does not
  upload files, create a release, or publish anything.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [string]$ServerMsi,
  [string]$AndroidApk,
  [string]$ReleaseNotes = "",
  [string]$MinimumSupportedVersion,
  [string]$ServerDownloadUrl = "https://github.com/wjmcspirit/miru/releases/latest/download/Miru-Server.msi",
  [string]$AndroidDownloadUrl = "https://github.com/wjmcspirit/miru/releases/latest/download/miru.apk",
  [string]$OutputPath = "updates/manifest.json"
)

$ErrorActionPreference = "Stop"
if ($Version -notmatch '^\d+(?:\.\d+){1,3}$') { throw "Invalid release version: $Version" }
if (-not $ServerMsi -and -not $AndroidApk) { throw "Pass at least one built MSI or APK." }
if ($MinimumSupportedVersion -and $MinimumSupportedVersion -notmatch '^\d+(?:\.\d+){1,3}$') {
  throw "Invalid minimum supported version: $MinimumSupportedVersion"
}

function New-Artifact([string]$file, [string]$url, [string]$extension) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Artifact not found: $file" }
  $parsed = [Uri]$url
  $expectedPath = if ($extension -eq "apk") {
    "/wjmcspirit/miru/releases/latest/download/miru.apk"
  } else {
    "/wjmcspirit/miru/releases/latest/download/Miru-Server.msi"
  }
  if (
    $parsed.Scheme -ne "https" -or
    $parsed.Host -ne "github.com" -or
    $parsed.AbsolutePath -ne $expectedPath -or
    $parsed.UserInfo -or
    $parsed.Query -or
    $parsed.Fragment
  ) {
    throw "Download URL is not the stable HTTPS Miru release asset address: $url"
  }
  $item = Get-Item -LiteralPath $file
  if ($item.Length -le 0) { throw "Artifact is empty: $file" }
  $entry = [ordered]@{
    version = $Version
    releaseDate = [DateTime]::UtcNow.ToString("yyyy-MM-dd")
    releaseNotes = $ReleaseNotes
    downloadUrl = $parsed.AbsoluteUri
    size = [long]$item.Length
    sha256 = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  if ($MinimumSupportedVersion) { $entry.minimumSupportedVersion = $MinimumSupportedVersion }
  return $entry
}

$manifest = [ordered]@{
  schemaVersion = 1
  server = if ($ServerMsi) { New-Artifact $ServerMsi $ServerDownloadUrl "msi" } else { $null }
  android = if ($AndroidApk) { New-Artifact $AndroidApk $AndroidDownloadUrl "apk" } else { $null }
}
$target = [System.IO.Path]::GetFullPath($OutputPath)
$parent = Split-Path -Parent $target
New-Item -ItemType Directory -Force -Path $parent | Out-Null
$json = $manifest | ConvertTo-Json -Depth 6
[System.IO.File]::WriteAllText($target, $json + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "Manifest data written to $target"
Write-Host "No files were uploaded and no release was published."
