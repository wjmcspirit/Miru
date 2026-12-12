# TUVO SERVER - the tray app.
# Keeps the media server running in the background and puts its pages one click away.
param([switch]$SelfTest, [string]$Exe = "")

$ErrorActionPreference = "Stop"

$home_ = Join-Path $env:APPDATA "Tuvo"
$configFile = Join-Path $home_ "config.json"
$logDir = Join-Path $home_ "logs"
$trayLog = Join-Path $logDir "tray.log"
# A tray installed before the rename finds its settings in the old folder; they move once, here.
foreach ($legacyName in @("Miru", "Mirufin")) {
  $legacyHome = Join-Path $env:APPDATA $legacyName
  if (-not (Test-Path (Join-Path $home_ "config.json")) -and (Test-Path $legacyHome)) {
    try { Move-Item -Path $legacyHome -Destination $home_ -Force }
    catch { Copy-Item -Path $legacyHome -Destination $home_ -Recurse -Force }
  }
}
New-Item -ItemType Directory -Force -Path $home_, $logDir | Out-Null
# The same goes for the sign-in entry written by an old tray: it points at a file that the
# installer removes, so it would fail at every sign-in if it were left behind. If one was there the
# viewer had start-at-sign-in on, so it is replaced by the new entry rather than just dropped.
$legacyRun = $false
foreach ($legacyEntry in @("Miru Server", "Mirufin Server")) {
  if (Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name $legacyEntry -ErrorAction SilentlyContinue) { $legacyRun = $true }
  Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name $legacyEntry -ErrorAction SilentlyContinue
}
# A few lines per start, so a tray that never shows an icon leaves an answer behind.
function Write-TrayLog([string]$text) {
  ((Get-Date -Format 's') + ' ' + $text) | Add-Content -Path $trayLog -Encoding UTF8
}
Write-TrayLog "starting (exe: $Exe)"

# The tray runs with no window, so a failure would leave nothing at all behind to read.
trap {
  ((Get-Date -Format 's') + ' failed: ' + ($_ | Out-String)) | Add-Content -Path $trayLog -Encoding UTF8
  try {
    [void][System.Windows.Forms.MessageBox]::Show("TUVO SERVER could not start its tray icon.`n`nSee " + $trayLog, "TUVO SERVER")
  } catch { }
  break
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
# An installed server is one executable; a source checkout is a bundle Node runs. The tray starts
# whichever of the two is beside it.
$bundle = if ($Exe) { $Exe } else { Join-Path $root "node_modules\.tuvo\mediaServer.mjs" }
$launcher = Join-Path $root "Tuvo Server.vbs"
$startupKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$startupName = "Tuvo Server"
if ($legacyRun) {
  try { Set-ItemProperty -Path $startupKey -Name $startupName -Value ('wscript.exe "' + $launcher + '"') } catch { }
}

$script:server = $null
$script:serverPid = $null
$script:greeted = $false

function Get-Port {
  try {
    $config = Get-Content -Raw -Path $configFile | ConvertFrom-Json
    if ($config.port) { return [int]$config.port }
  } catch { }
  return 8096
}

function Test-Server([int]$port) {
  try {
    $response = Invoke-WebRequest -Uri "http://127.0.0.1:$port/health" -UseBasicParsing -TimeoutSec 2
    if ($response.StatusCode -eq 200) { return ($response.Content | ConvertFrom-Json) }
  } catch { }
  return $null
}

function Start-Server {
  $running = Test-Server (Get-Port)
  if ($running) {
    # A server started from a console window answers here too; remembering its pid is what lets
    # this tray's Quit and Restart commands reach it.
    if ($running.pid) { $script:serverPid = [int]$running.pid }
    return $true
  }
  if (-not $Exe -and -not (Test-Path $bundle)) {
    $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if ($npm) {
      $build = Start-Process -FilePath $npm.Source -ArgumentList "run", "server:build" -WorkingDirectory $root -WindowStyle Hidden -Wait -PassThru
      if ($build.ExitCode -ne 0) { return $false }
    }
  }
  if (-not (Test-Path $bundle)) { return $false }
  $shared = @{
    WorkingDirectory = $root
    WindowStyle = "Hidden"
    PassThru = $true
    RedirectStandardOutput = (Join-Path $logDir "server.log")
    RedirectStandardError = (Join-Path $logDir "server.err.log")
  }
  if ($Exe) {
    # Tells the executable it was started to serve, not to hand over to a tray of its own.
    $previous = $env:TUVO_TRAY_SERVER
    $env:TUVO_TRAY_SERVER = "1"
    try {
      $script:server = Start-Process -FilePath $bundle @shared
    } finally {
      $env:TUVO_TRAY_SERVER = $previous
    }
  } else {
    $script:server = Start-Process -FilePath "node" -ArgumentList "`"$bundle`"" @shared
  }
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    $port = Get-Port
    if (Test-Server $port) { return $true }
    if ($script:server.HasExited) { return $false }
  }
  return $false
}

function Stop-Server {
  if ($script:server -and -not $script:server.HasExited) {
    Stop-Process -Id $script:server.Id -Force -ErrorAction SilentlyContinue
  } elseif ($script:serverPid) {
    Stop-Process -Id $script:serverPid -Force -ErrorAction SilentlyContinue
  }
  $script:server = $null
  $script:serverPid = $null
}

function Open-Url([string]$path) {
  $port = Get-Port
  if (-not (Test-Server $port)) { Start-Server | Out-Null }
  Start-Process ("http://127.0.0.1:$port" + $path)
}

function New-Icon {
  # The approved TUVO app icon travels beside this script, so the tray wears the same mark as the
  # application instead of a second, hand-drawn one.
  $iconPath = Join-Path $PSScriptRoot "tuvo-tray.ico"
  if (-not (Test-Path $iconPath)) { throw "Tray icon not found: $iconPath" }
  return New-Object System.Drawing.Icon -ArgumentList $iconPath
}

function Set-Startup([bool]$enabled) {
  if ($enabled) {
    New-ItemProperty -Path $startupKey -Name $startupName -Value "wscript.exe `"$launcher`"" -PropertyType String -Force | Out-Null
  } else {
    Remove-ItemProperty -Path $startupKey -Name $startupName -ErrorAction SilentlyContinue
  }
  try {
    $config = Get-Content -Raw -Path $configFile | ConvertFrom-Json
    $config | Add-Member -NotePropertyName startAtLogin -NotePropertyValue $enabled -Force
    # Set-Content -Encoding UTF8 writes a byte order mark with Windows PowerShell, and the server's
    # JSON.parse rejects one: the settings would read as missing and be replaced by fresh ones.
    # Plain UTF-8 is written instead, leaving every other setting in the file as it was.
    $json = $config | ConvertTo-Json -Depth 5
    [System.IO.File]::WriteAllText($configFile, $json, (New-Object System.Text.UTF8Encoding($false)))
  } catch { }
}

function Test-Startup {
  $value = (Get-ItemProperty -Path $startupKey -Name $startupName -ErrorAction SilentlyContinue).$startupName
  return [bool]$value
}

if (-not (Start-Server)) {
  [System.Windows.Forms.MessageBox]::Show(
    "TUVO SERVER could not start.`n`nSee " + (Join-Path $logDir "server.err.log"),
    "TUVO SERVER",
    [System.Windows.Forms.MessageBoxButtons]::OK,
    [System.Windows.Forms.MessageBoxIcon]::Warning
  ) | Out-Null
  exit 1
}

$icon = New-Object System.Windows.Forms.NotifyIcon
$icon.Icon = New-Icon
$icon.Visible = $false
$icon.Text = "TUVO SERVER"

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add("Open TUVO")
$open.add_Click({ Open-Url "/" })
$dash = $menu.Items.Add("Server dashboard")
$dash.add_Click({ Open-Url "/admin" })
[void]$menu.Items.Add("-")
$status = $menu.Items.Add("Starting...")
$status.Enabled = $false
$rescan = $menu.Items.Add("Rescan library")
$rescan.add_Click({ Open-Url "/admin" })
$restart = $menu.Items.Add("Restart server")
$restart.add_Click({
  Stop-Server
  Start-Server | Out-Null
  Update-Tray
})
$startWithWindows = New-Object System.Windows.Forms.ToolStripMenuItem "Start with Windows"
$startWithWindows.CheckOnClick = $true
$startWithWindows.Checked = Test-Startup
$startWithWindows.add_CheckedChanged({ Set-Startup $startWithWindows.Checked })
[void]$menu.Items.Add($startWithWindows)
$folder = $menu.Items.Add("Open server folder")
$folder.add_Click({ Start-Process explorer.exe $home_ })
[void]$menu.Items.Add("-")
$quit = $menu.Items.Add("Quit TUVO SERVER")
$quit.add_Click({
  Stop-Server
  $icon.Visible = $false
  [System.Windows.Forms.Application]::Exit()
})

# Two tray icons for one server are a puzzle, never a help.
if (-not $SelfTest) {
  $trays = @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine -match 'tuvo\.ps1' })
  if ($trays.Count -gt 0) {
    Write-TrayLog "another tray is already running ($($trays[0].ProcessId)); quitting"
    exit 0
  }
}

$icon.ContextMenuStrip = $menu
$icon.add_DoubleClick({ Open-Url "/" })

function Update-Tray {
  $port = Get-Port
  $health = Test-Server $port
  if ($health) {
    $count = 0
    if ($null -ne $health.items) { $count = [int]$health.items }
    $name = "TUVO SERVER"
    if ($health.serverName) { $name = $health.serverName }
    $status.Text = "$name  ·  $count titles  ·  port $port"
    $icon.Text = ("$name - $count titles").Substring(0, [Math]::Min(62, ("$name - $count titles").Length))
    if (-not $icon.Visible) {
      $icon.Visible = $true
      # Windows 11 puts a new tray icon in the overflow drawer, so this says where it went.
      if (-not $script:greeted -and -not $SelfTest) {
        $script:greeted = $true
        $icon.ShowBalloonTip(8000, "TUVO SERVER", "$name is running with $count titles.`nDouble-click the TUVO icon to open TUVO.", [System.Windows.Forms.ToolTipIcon]::Info)
      }
    }
  } else {
    $status.Text = "Stopped"
    $icon.Text = "TUVO SERVER - stopped"
  }
}

function Complete-UpdateHandoff {
  $completion = Join-Path $home_ "update-complete.json"
  if (-not (Test-Path $completion)) { return }
  try {
    $result = Get-Content -Raw -Path $completion | ConvertFrom-Json
    Remove-Item -LiteralPath $completion -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $home_ "update-in-progress.json") -Force -ErrorAction SilentlyContinue
    Write-TrayLog ("update finished (success: " + [bool]$result.success + ")")
    if (-not (Start-Server)) {
      $icon.ShowBalloonTip(10000, "TUVO SERVER update", "The update finished, but the server did not restart. See " + (Join-Path $logDir "server.err.log"), [System.Windows.Forms.ToolTipIcon]::Warning)
      Update-Tray
      return
    }
    Update-Tray
    if ($result.success) {
      $version = if ($result.version) { " " + [string]$result.version } else { "" }
      $icon.ShowBalloonTip(8000, "TUVO SERVER updated", "TUVO SERVER" + $version + " is running. Your settings and library are unchanged.", [System.Windows.Forms.ToolTipIcon]::Info)
    } else {
      $message = if ($result.message) { [string]$result.message } else { "The previous server version was restarted." }
      $icon.ShowBalloonTip(10000, "TUVO SERVER update did not finish", $message, [System.Windows.Forms.ToolTipIcon]::Warning)
    }
  } catch {
    Write-TrayLog ("could not finish update handoff: " + $_.Exception.Message)
  }
}

if ($SelfTest) {
  Update-Tray
  Write-Output ("tray ok: " + $status.Text)
  $icon.Visible = $false
  $icon.Dispose()
  exit 0
}

Update-Tray
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 15000
$timer.add_Tick({
  Complete-UpdateHandoff
  Update-Tray
})
$timer.Start()

[System.Windows.Forms.Application]::Run()
Write-TrayLog 'tray window closed; quitting'
