$ErrorActionPreference = 'SilentlyContinue'
$DataDir = 'D:\Jarvis\data'
New-Item -ItemType Directory -Path $DataDir -Force | Out-Null

# 1. Index ALL installed Start Menu / Microsoft Store (UWP) apps via Get-StartApps
$apps = Get-StartApps | Sort-Object Name | ForEach-Object {
    [PSCustomObject]@{
        key = (($_.Name -replace '[^a-zA-Z0-9]+', '_').Trim('_')).ToLower()
        name = $_.Name
        appId = $_.AppID
    }
} | Where-Object { $_.key -and $_.appId }

# Deduplicate keys
$seen = @{}
$uniqueApps = @()
foreach ($a in $apps) {
    if (-not $seen.ContainsKey($a.key)) {
        $seen[$a.key] = $true
        $uniqueApps += $a
    }
}

$indexPath = Join-Path $DataDir 'app_index.json'
$uniqueApps | ConvertTo-Json -Depth 4 | Set-Content -Path $indexPath -Encoding utf8

# 2. Detect Chrome profile directory names (read-only metadata — zero cookies/passwords)
$localStatePath = "$env:LOCALAPPDATA\Google\Chrome\User Data\Local State"
$profiles = @()
if (Test-Path $localStatePath) {
    try {
        $state = Get-Content $localStatePath -Raw | ConvertFrom-Json
        $infoCache = $state.profile.info_cache
        foreach ($prop in $infoCache.PSObject.Properties) {
            $profiles += [PSCustomObject]@{
                directory = $prop.Name
                displayName = $prop.Value.name
            }
        }
    } catch {}
}

$chromeProfilesPath = Join-Path $DataDir 'chrome_profiles.json'
$profiles | ConvertTo-Json -Depth 4 | Set-Content -Path $chromeProfilesPath -Encoding utf8

# 3. Seed default trusted apps, bookmarks, routines, and trusted domains if absent
$appsJsonPath = Join-Path $DataDir 'apps.json'
if (-not (Test-Path $appsJsonPath)) {
    @{
        camera = @{ type = 'uri'; target = 'microsoft.windows.camera:' }
        calculator = @{ type = 'exe'; target = 'C:\Windows\System32\calc.exe' }
        notepad = @{ type = 'exe'; target = 'C:\Windows\System32\notepad.exe' }
        vscode = @{ type = 'exe'; target = 'D:\my_coding_apps\Microsoft VS Code\Code.exe' }
        explorer = @{ type = 'exe'; target = 'C:\Windows\explorer.exe'; args = @('D:\Jarvis\workspace') }
        settings = @{ type = 'uri'; target = 'ms-settings:' }
    } | ConvertTo-Json -Depth 4 | Set-Content -Path $appsJsonPath -Encoding utf8
}

$bookmarksPath = Join-Path $DataDir 'bookmarks.json'
if (-not (Test-Path $bookmarksPath)) {
    $defaultProfile = if ($profiles.Count -gt 0) { $profiles[0].directory } else { 'Default' }
    @{
        upstox = @{ url = 'https://pro.upstox.com'; browser = 'chrome'; profile = $defaultProfile }
        github = @{ url = 'https://github.com/SagarVakharia'; browser = 'chrome'; profile = $defaultProfile }
        jarvis_repo = @{ url = 'https://github.com/SagarVakharia/jarvis'; browser = 'chrome'; profile = $defaultProfile }
        gmail = @{ url = 'https://mail.google.com'; browser = 'chrome'; profile = $defaultProfile }
    } | ConvertTo-Json -Depth 4 | Set-Content -Path $bookmarksPath -Encoding utf8
}

$trustedDomainsPath = Join-Path $DataDir 'trusted_domains.json'
if (-not (Test-Path $trustedDomainsPath)) {
    @('github.com', 'api.github.com', 'nextjs.org', 'react.dev', 'developer.mozilla.org') |
        ConvertTo-Json | Set-Content -Path $trustedDomainsPath -Encoding utf8
}

$routinesPath = Join-Path $DataDir 'routines.json'
if (-not (Test-Path $routinesPath)) {
    @{
        coding = @(
            @{ type = 'app'; target = 'vscode' },
            @{ type = 'bookmark'; target = 'jarvis_repo' }
        )
        trading = @(
            @{ type = 'bookmark'; target = 'upstox' }
        )
    } | ConvertTo-Json -Depth 5 | Set-Content -Path $routinesPath -Encoding utf8
}

Write-Output (@{
    ok = $true
    indexedApps = $uniqueApps.Count
    chromeProfiles = $profiles
} | ConvertTo-Json -Depth 4)
