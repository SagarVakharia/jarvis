$ErrorActionPreference = 'Stop'
$TaskName = 'JarvisLocalDaemon'
$DaemonScript = 'D:\my_coding_apps\jarvis\scripts\jarvis-daemon.ps1'

$action = New-ScheduledTaskAction `
    -Execute 'powershell.exe' `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$DaemonScript`""

$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Description 'Always-on local Jarvis v2 daemon (127.0.0.1 loopback only, tray + watchdog + hotkeys).' `
    -Force | Out-Null

Write-Host "Registered Windows login task: $TaskName"
Write-Host 'To remove later, run: D:\my_coding_apps\jarvis\scripts\uninstall-autostart.ps1'
