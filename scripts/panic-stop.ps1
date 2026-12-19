$ErrorActionPreference = 'SilentlyContinue'
$podman = 'C:\Program Files\RedHat\Podman\podman.exe'
$killedContainers = $false

# Fast-path: only invoke podman if WSL2 VM is actually running (keeps Panic Stop <1s when idle)
$vmRunning = [bool](Get-Process -Name 'vmmemWSL', 'vmmem' -ErrorAction SilentlyContinue)
if ($vmRunning -and (Test-Path $podman)) {
    & $podman kill --all 2>$null | Out-Null
    $killedContainers = $true
}

$result = @{
    ok = $true
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    vmRunning = $vmRunning
    killedContainers = $killedContainers
} | ConvertTo-Json -Compress

Write-Output $result
