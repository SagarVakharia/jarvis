$ErrorActionPreference = 'SilentlyContinue'
$podman = 'C:\Program Files\RedHat\Podman\podman.exe'
$killedContainers = $false

if (Test-Path $podman) {
    $ids = & $podman ps -q 2>$null
    if ($ids) {
        & $podman kill --all 2>$null | Out-Null
        $killedContainers = $true
    }
}

$result = @{
    ok = $true
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    killedContainers = $killedContainers
} | ConvertTo-Json -Compress

Write-Output $result
