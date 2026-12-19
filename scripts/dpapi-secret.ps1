param(
    [Parameter(Mandatory=$true)]
    [ValidateSet('get', 'init')]
    [string]$Action,
    [string]$SecretPath = 'D:\Jarvis\secrets\db.key.dpapi'
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security

$parent = Split-Path -Parent $SecretPath
if (-not (Test-Path $parent)) {
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
}

if (-not (Test-Path $SecretPath)) {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes)
    $rng.Dispose()
    $protected = [System.Security.Cryptography.ProtectedData]::Protect(
        $bytes,
        $null,
        [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    [System.IO.File]::WriteAllBytes($SecretPath, $protected)
    [Array]::Clear($bytes, 0, $bytes.Length)
}

if ($Action -eq 'init') {
    Write-Output 'OK'
    exit 0
}

$cipher = [System.IO.File]::ReadAllBytes($SecretPath)
$plain = [System.Security.Cryptography.ProtectedData]::Unprotect(
    $cipher,
    $null,
    [System.Security.Cryptography.DataProtectionScope]::CurrentUser
)
try {
    $hex = ($plain | ForEach-Object { $_.ToString('x2') }) -join ''
    Write-Output $hex
} finally {
    [Array]::Clear($plain, 0, $plain.Length)
}
