<#
Sets up a restaurant computer, once. Run it from the Voice-assistant folder in PowerShell:

    powershell -ExecutionPolicy Bypass -File scripts\setup-windows.ps1

It installs Node.js, Git and Python if they're missing (with winget), installs and builds the app,
sets up Whisper speech recognition (GPU if there's an NVIDIA card, otherwise CPU), writes .env,
keeps the computer from sleeping, opens the tablet ports on private networks (when run as
administrator), and makes Windows start the app at sign-in with `npm run supervise`, which restarts it
if it stops and updates it at night. Running it again is safe: finished steps are skipped.

Options: -SupabaseUrl, -AnonKey, -AdminUrl (asked for when missing and not already in .env),
-NoWhisper, -NoAutostart, -NoSleepChange, -DryRun (only says what it would do),
-RemoteAccess (installs Cloudflare's cloudflared so the owner can open the staff dashboard away from the
restaurant; the address appears in the Admin portal).
#>
param(
  [string]$SupabaseUrl,
  [string]$AnonKey,
  [string]$AdminUrl,
  [switch]$NoWhisper,
  [switch]$NoAutostart,
  [switch]$NoSleepChange,
  [switch]$RemoteAccess,
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$TaskName = 'Crisp restaurant server'

function Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }
function Do-It([string]$what, [scriptblock]$action) {
  if ($DryRun) { Write-Host "   would: $what"; return }
  Write-Host "   $what"
  & $action
}
function Have($cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
function Check($ok, $message) { if (-not $ok -and -not $DryRun) { throw $message } }

# ---------- programs ----------
Step 'Programs'
$needs = @(
  @{ Cmd = 'node'; Id = 'OpenJS.NodeJS.LTS'; Name = 'Node.js' },
  @{ Cmd = 'git'; Id = 'Git.Git'; Name = 'Git' }
)
if (-not $NoWhisper) { $needs += @{ Cmd = 'python'; Id = 'Python.Python.3.12'; Name = 'Python 3.12' } }
if ($RemoteAccess) { $needs += @{ Cmd = 'cloudflared'; Id = 'Cloudflare.cloudflared'; Name = 'Cloudflare Tunnel (cloudflared)' } }
foreach ($n in $needs) {
  # The Microsoft Store's python.exe stub doesn't count as Python.
  $found = (Have $n.Cmd) -and -not ($n.Cmd -eq 'python' -and (Get-Command python).Source -like '*WindowsApps*')
  if ($found) { Write-Host "   $($n.Name): installed"; continue }
  Check (Have 'winget') "winget is missing. Install $($n.Name) yourself, then run this again."
  Do-It "install $($n.Name)" { winget install --id $n.Id -e --silent --accept-package-agreements --accept-source-agreements; Refresh-Path }
}
if (Have 'node') {
  $major = [int]((node --version).TrimStart('v').Split('.')[0])
  Check ($major -ge 22) "Node.js $major is too old; version 22.5 or newer is needed. Update it, then run this again."
}

# ---------- the app ----------
Step 'The app'
Do-It 'install packages (npm ci)' { npm ci --no-audit --no-fund; Check ($LASTEXITCODE -eq 0) 'npm ci failed.' }
Do-It 'build (npm run build)' { npm run build; Check ($LASTEXITCODE -eq 0) 'The build failed.' }

# ---------- settings ----------
Step 'Settings (.env)'
$envFile = Join-Path $Root '.env'
if (-not (Test-Path $envFile)) { Do-It 'create .env from .env.example' { Copy-Item (Join-Path $Root '.env.example') $envFile } }
function Get-EnvValue($key) {
  if (-not (Test-Path $envFile)) { return '' }
  $line = Get-Content $envFile | Where-Object { $_ -match "^\s*$key=" } | Select-Object -Last 1
  if ($line) { return ($line -replace "^\s*$key=", '').Trim() } else { return '' }
}
function Set-EnvValue($key, $value) {
  if ($DryRun) { Write-Host "   would set $key"; return }
  $lines = if (Test-Path $envFile) { @(Get-Content $envFile) } else { @() }
  $done = $false
  $lines = $lines | ForEach-Object { if ($_ -match "^\s*$key=") { $done = $true; "$key=$value" } else { $_ } }
  if (-not $done) { $lines += "$key=$value" }
  Set-Content -Path $envFile -Value $lines -Encoding utf8
  Write-Host "   set $key"
}
$wanted = [ordered]@{
  SUPABASE_URL = @($SupabaseUrl, 'Supabase project URL (https://....supabase.co), from your provider')
  SUPABASE_ANON_KEY = @($AnonKey, 'Supabase anon (public) key, from your provider. Never the service role key')
  ADMIN_URL = @($AdminUrl, 'Admin app address ending in /admin, e.g. https://example.com/admin')
}
foreach ($key in $wanted.Keys) {
  $given, $prompt = $wanted[$key]
  if ($given) { Set-EnvValue $key $given; continue }
  if (Get-EnvValue $key) { Write-Host "   ${key}: already set"; continue }
  if ($DryRun) { Write-Host "   would ask for $key"; continue }
  $answer = Read-Host "   $prompt (Enter to leave unset)"
  if ($answer) { Set-EnvValue $key $answer.Trim() }
}
if ($RemoteAccess) { Set-EnvValue 'REMOTE_ACCESS' 'on' }
if ((Get-EnvValue 'SUPABASE_ANON_KEY') -match 'service_role') { throw 'That is the service role key. Put only the anon key on restaurant computers.' }

# ---------- Whisper ----------
if (-not $NoWhisper) {
  Step 'Speech recognition (Whisper)'
  $py = Join-Path $Root 'whisper-service\.venv\Scripts\python.exe'
  $gpu = Have 'nvidia-smi'
  if (-not (Test-Path $py)) { Do-It 'create the Python environment' { python -m venv whisper-service\.venv } }
  $hasTorch = $false
  if (Test-Path $py) { & $py -c "import torch" 2>$null; $hasTorch = ($LASTEXITCODE -eq 0) }
  if (-not $hasTorch) {
    $index = if ($gpu) { 'https://download.pytorch.org/whl/cu128' } else { 'https://download.pytorch.org/whl/cpu' }
    Do-It "install PyTorch for $(if ($gpu) { 'the NVIDIA GPU' } else { 'the CPU' })" { & $py -m pip install --quiet torch --index-url $index; Check ($LASTEXITCODE -eq 0) 'Installing PyTorch failed.' }
  }
  Do-It 'install the Whisper service' { & $py -m pip install --quiet -r whisper-service\requirements.txt; Check ($LASTEXITCODE -eq 0) 'Installing Whisper failed.' }
  # Without a GPU the small model is too slow for a guest waiting; base still understands Hindi and Marathi.
  if (-not $gpu -and -not (Get-EnvValue 'WHISPER_MODEL')) { Set-EnvValue 'WHISPER_MODEL' 'base' }
}

# ---------- the computer ----------
Step 'This computer'
if (-not $NoSleepChange) {
  Do-It 'keep it awake on mains power (sleep and hibernate off)' { powercfg /change standby-timeout-ac 0; powercfg /change hibernate-timeout-ac 0 }
}
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($admin) {
  if (-not (Get-NetFirewallRule -DisplayName 'Crisp tablets' -ErrorAction SilentlyContinue)) {
    Do-It 'let tablets on private networks reach ports 3000 and 3443' { New-NetFirewallRule -DisplayName 'Crisp tablets' -Direction Inbound -Protocol TCP -LocalPort 3000, 3443 -Profile Private -Action Allow | Out-Null }
  } else { Write-Host '   firewall rule: already there' }
} else {
  Write-Host '   Not run as administrator, so the firewall was left alone. Windows will ask the first time tablets connect: allow Private networks.' -ForegroundColor Yellow
}

# ---------- start at sign-in ----------
if (-not $NoAutostart) {
  Step 'Start at sign-in'
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { $node = 'node.exe' }
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -WorkingDirectory $Root `
    -Argument "-NoProfile -WindowStyle Hidden -Command `"& '$node' scripts\supervise.mjs`""
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew
  Do-It "register the '$TaskName' task" {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description 'Runs the Crisp restaurant server (npm run supervise) at sign-in.' -Force | Out-Null
  }
  Do-It 'start it now' { Start-ScheduledTask -TaskName $TaskName }
}

Step 'Done'
Write-Host @"
   Open http://localhost:3000/restaurant on this computer to connect it to the restaurant account.
   Tablets: open http://<this computer's address>:3000/tablet-setup on each one (README, "Setting up a restaurant computer").
   Logs:    $Root\data\logs
   For power cuts, set this computer to sign in by itself (README, "Setting up a restaurant computer").
"@
