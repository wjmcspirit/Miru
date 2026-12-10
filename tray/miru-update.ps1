# Download, verify and install a Miru Server MSI without stopping the server until it is ready.
param(
  [Parameter(Mandatory = $true)][string]$Url,
  [Parameter(Mandatory = $true)][string]$Version,
  [Parameter(Mandatory = $true)][string]$Sha256,
  [Parameter(Mandatory = $true)][long]$Size
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
if (Test-Path variable:PSNativeCommandUseErrorActionPreference) { $PSNativeCommandUseErrorActionPreference = $false }

$home_ = Join-Path $env:APPDATA "Miru"
$logDir = Join-Path $home_ "logs"
$inProgress = Join-Path $home_ "update-in-progress.json"
$completed = Join-Path $home_ "update-complete.json"

function Write-JsonAtomically([string]$path, $value) {
  $temporary = $path + "." + [Guid]::NewGuid().ToString("N") + ".tmp"
  $json = $value | ConvertTo-Json -Compress -Depth 4
  [System.IO.File]::WriteAllText($temporary, $json, (New-Object System.Text.UTF8Encoding($false)))
  Move-Item -LiteralPath $temporary -Destination $path -Force
}

function Trusted-Host([string]$hostName) {
  $name = $hostName.ToLowerInvariant()
  return $name -in @("github.com", "api.github.com", "raw.githubusercontent.com") -or $name.EndsWith(".githubusercontent.com")
}

function Notify-Error([string]$message) {
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show(
      $message + "`n`nMiru Server was not changed. See " + (Join-Path $logDir "tray.log"),
      "Miru Server update",
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Warning
    )
  } catch { }
}

$handoffStarted = $false
$msi = ""
try {
  New-Item -ItemType Directory -Force -Path $home_, $logDir, (Join-Path $home_ "updates") | Out-Null
  if (Test-Path $inProgress) { throw "Another Miru Server update is already in progress." }
  if ($Version -notmatch '^\d+(?:\.\d+){1,3}$') { throw "The update version is invalid." }
  if ($Size -le 0 -or $Size -gt 1GB) { throw "The update size is outside the allowed range." }
  if ($Sha256 -notmatch '^(?i:[0-9a-f]{64})$') { throw "The update checksum is invalid." }

  $uri = [Uri]$Url
  if (
    $uri.Scheme -ne "https" -or
    $uri.Host -ne "github.com" -or
    $uri.AbsolutePath -ne "/wjmcspirit/miru/releases/latest/download/Miru-Server.msi" -or
    $uri.UserInfo -or
    $uri.Query -or
    $uri.Fragment
  ) {
    throw "The update address is not a trusted Miru installer URL."
  }

  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $token = [Guid]::NewGuid().ToString("N")
  $msi = Join-Path (Join-Path $home_ "updates") ("Miru-Server-" + $Version + "-" + $token + ".msi")
  $response = Invoke-WebRequest -Uri $uri -OutFile $msi -UseBasicParsing -TimeoutSec 180 -PassThru
  $finalUri = $response.BaseResponse.ResponseUri
  if (-not $finalUri -or $finalUri.Scheme -ne "https" -or -not (Trusted-Host $finalUri.Host)) {
    throw "The installer download redirected to an untrusted address."
  }
  $file = Get-Item -LiteralPath $msi
  if ($file.Length -ne $Size) { throw "The installer size did not match the update manifest." }
  $actualHash = (Get-FileHash -LiteralPath $msi -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -ne $Sha256.ToLowerInvariant()) { throw "The installer checksum did not match. The downloaded file will not be run." }
  $stream = [System.IO.File]::OpenRead($msi)
  try {
    $header = New-Object byte[] 8
    if ($stream.Read($header, 0, 8) -ne 8 -or [BitConverter]::ToString($header) -ne "D0-CF-11-E0-A1-B1-1A-E1") {
      throw "The verified download is not a Windows Installer package."
    }
  } finally { $stream.Dispose() }

  Write-JsonAtomically $inProgress @{ version = $Version; token = $token }
  $handoffStarted = $true
  $configFile = Join-Path $home_ "config.json"
  $port = 8096
  try {
    $config = Get-Content -Raw -LiteralPath $configFile | ConvertFrom-Json
    if ($config.port) { $port = [int]$config.port }
  } catch { }
  $stopUrl = "http://127.0.0.1:$port/admin/api/update-stop"
  $stopResponse = Invoke-WebRequest -Uri $stopUrl -Method Post -Body "{}" -ContentType "application/json" -UseBasicParsing -TimeoutSec 8
  if ($stopResponse.StatusCode -ne 200) { throw "Miru Server did not accept the safe update handoff." }

  $stopped = $false
  for ($attempt = 0; $attempt -lt 90; $attempt++) {
    Start-Sleep -Seconds 1
    try {
      $health = Invoke-WebRequest -Uri "http://127.0.0.1:$port/health" -UseBasicParsing -TimeoutSec 2
      if ($health.StatusCode -ne 200) { $stopped = $true; break }
    } catch { $stopped = $true; break }
  }
  if (-not $stopped) { throw "Miru Server did not close in time. The installer was not started." }

  $installer = Start-Process -FilePath "msiexec.exe" -ArgumentList @("/i", ('"{0}"' -f $msi), "/passive", "/norestart") -Wait -PassThru
  if ($installer.ExitCode -notin @(0, 3010)) {
    throw "Windows Installer reported error $($installer.ExitCode). Windows rolled back the update; Miru will restart."
  }
  Write-JsonAtomically $completed @{ success = $true; version = $Version; message = "" }
} catch {
  $message = $_.Exception.Message
  if ($handoffStarted) {
    try { Write-JsonAtomically $completed @{ success = $false; version = $Version; message = $message } } catch { }
  }
  Notify-Error $message
  exit 1
}
