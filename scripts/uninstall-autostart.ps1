$ErrorActionPreference = 'SilentlyContinue'
$TaskName = 'JarvisLocalDaemon'
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Write-Host "Removed Windows login task: $TaskName"
