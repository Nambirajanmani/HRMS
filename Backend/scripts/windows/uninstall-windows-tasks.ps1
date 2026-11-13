# Removes the HRMS scheduled tasks and firewall rule (run PowerShell as Administrator).
# Data, backups and documents are NOT touched.
$ErrorActionPreference = "Continue"
foreach ($t in "HRMS Server", "HRMS Nightly Backup") {
  if (Get-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $t
    Unregister-ScheduledTask -TaskName $t -Confirm:$false
    Write-Host "Removed task '$t'"
  }
}
Get-NetFirewallRule -DisplayName "HRMS (TCP *" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
Write-Host "Removed HRMS firewall rule(s). Data and backups are untouched."
