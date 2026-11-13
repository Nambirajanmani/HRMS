# Installs HRMS on this Windows machine as two scheduled tasks (run PowerShell as Administrator):
#   "HRMS Server"         starts at boot, restarts automatically if it stops
#   "HRMS Nightly Backup" runs scripts\backup.js every night
# and opens the HRMS port in Windows Firewall for the office network (Domain/Private profiles only).
#
#   powershell -ExecutionPolicy Bypass -File scripts\windows\install-windows-tasks.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\windows\install-windows-tasks.ps1 -BackupTime "02:00"
#
# Undo with uninstall-windows-tasks.ps1. Check status with:  Get-ScheduledTask HRMS*
param(
  [string]$BackupTime = "01:30"
)
$ErrorActionPreference = "Stop"

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw "Run this in PowerShell opened with 'Run as administrator'."
}

$backend = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$node = (Get-Command node -ErrorAction Stop).Source
$envFile = Join-Path $backend ".env"
if (-not (Test-Path $envFile)) { throw "$envFile not found. Create it from .env.production.example first." }

# Read PORT and NODE_ENV from .env
$envText = Get-Content $envFile -Raw
$port = if ($envText -match '(?m)^\s*PORT\s*=\s*"?(\d+)') { [int]$Matches[1] } else { 3001 }
if ($envText -notmatch '(?m)^\s*NODE_ENV\s*=\s*"?production') { Write-Warning "NODE_ENV is not 'production' in .env" }

$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
$system = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest

# 1. Server
$serverAction = New-ScheduledTaskAction -Execute $node -Argument "src\server.js" -WorkingDirectory $backend
Register-ScheduledTask -TaskName "HRMS Server" -Description "HRMS web server (API and screens) on port $port" `
  -Action $serverAction -Trigger (New-ScheduledTaskTrigger -AtStartup) -Settings $settings -Principal $system -Force | Out-Null
Write-Host "Registered task 'HRMS Server' (starts at boot, restarts on failure)"

# 2. Nightly backup
$backupSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2) -AllowStartIfOnBatteries
$backupAction = New-ScheduledTaskAction -Execute $node -Argument "scripts\backup.js" -WorkingDirectory $backend
Register-ScheduledTask -TaskName "HRMS Nightly Backup" -Description "Backs up the HRMS database and documents to the backups folder" `
  -Action $backupAction -Trigger (New-ScheduledTaskTrigger -Daily -At $BackupTime) -Settings $backupSettings -Principal $system -Force | Out-Null
Write-Host "Registered task 'HRMS Nightly Backup' (daily at $BackupTime)"

# 3. Firewall: office network only
Get-NetFirewallRule -DisplayName "HRMS (TCP $port)" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName "HRMS (TCP $port)" -Direction Inbound -Protocol TCP -LocalPort $port -Action Allow -Profile Domain,Private | Out-Null
Write-Host "Firewall: TCP $port allowed on Domain/Private networks (not Public)"

Start-ScheduledTask -TaskName "HRMS Server"
Start-Sleep -Seconds 5
try {
  $health = Invoke-RestMethod "http://localhost:$port/api/health" -TimeoutSec 10
  Write-Host "Server is up: database $($health.database)" -ForegroundColor Green
  Write-Host "Users open:  http://$($env:COMPUTERNAME):$port/admin/login  (Admins)   http://$($env:COMPUTERNAME):$port/login  (Employees)"
} catch {
  Write-Warning "Server did not answer yet. Check $backend\logs\error.log"
}
