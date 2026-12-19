$ErrorActionPreference = 'Stop'
$AppDir = 'D:\my_coding_apps\jarvis'

# 1. Generate ephemeral per-session token for the local voice server (never stored on disk)
$rngBytes = New-Object byte[] 24
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($rngBytes)
$rng.Dispose()
$voiceToken = ($rngBytes | ForEach-Object { $_.ToString('x2') }) -join ''
$env:JARVIS_VOICE_TOKEN = $voiceToken

# 2. Ensure Ollama is running strictly on 127.0.0.1:11434 with hardened cuda_v12 settings
$ollamaExe = "$env:LOCALAPPDATA\Programs\Ollama\ollama.exe"
$ollamaUp = $false
try {
    Invoke-RestMethod 'http://127.0.0.1:11434/api/version' -TimeoutSec 2 | Out-Null
    $ollamaUp = $true
} catch {}

if (-not $ollamaUp) {
    Write-Host 'Starting hardened Ollama server (cuda_v12, 127.0.0.1:11434)...'
    $env:OLLAMA_HOST = '127.0.0.1:11434'
    $env:OLLAMA_MODELS = 'D:\Jarvis\models\ollama'
    $env:OLLAMA_MAX_LOADED_MODELS = '1'
    $env:OLLAMA_NUM_PARALLEL = '1'
    $env:OLLAMA_FLASH_ATTENTION = '0'
    $env:OLLAMA_KV_CACHE_TYPE = 'f16'
    $env:OLLAMA_ORIGINS = 'http://127.0.0.1:3000'
    $env:OLLAMA_NO_CLOUD = 'true'
    $env:OLLAMA_VULKAN = 'false'
    $env:OLLAMA_LLM_LIBRARY = 'cuda_v12'
    Start-Process -FilePath $ollamaExe -ArgumentList 'serve' -WindowStyle Hidden
    for ($i = 0; $i -lt 30; $i++) {
        try { Invoke-RestMethod 'http://127.0.0.1:11434/api/version' -TimeoutSec 2 | Out-Null; break } catch { Start-Sleep -Seconds 1 }
    }
}

# 3. Start local CPU voice server (127.0.0.1:3001)
$voiceUp = $false
try {
    Invoke-RestMethod 'http://127.0.0.1:3001/health' -TimeoutSec 1 | Out-Null
    $voiceUp = $true
} catch {}

if (-not $voiceUp) {
    Write-Host 'Starting offline CPU voice server (127.0.0.1:3001)...'
    Start-Process -FilePath 'D:\Jarvis\voice-venv\Scripts\python.exe' -ArgumentList "$AppDir\scripts\voice-server.py" -WindowStyle Hidden
}

# 4. Start production Next.js server strictly on 127.0.0.1:3000
Write-Host 'Starting Jarvis Desktop UI on http://127.0.0.1:3000 ...'
$nodeExe = 'C:\Program Files\nodejs\node.exe'
$nextProc = Start-Process -FilePath $nodeExe -ArgumentList 'node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','3000' -WorkingDirectory $AppDir -PassThru -WindowStyle Hidden

for ($i = 0; $i -lt 30; $i++) {
    try {
        Invoke-WebRequest -Uri 'http://127.0.0.1:3000/api/session' -UseBasicParsing -TimeoutSec 2 | Out-Null
        break
    } catch {
        Start-Sleep -Milliseconds 500
    }
}

Write-Host "Jarvis is ready (PID $($nextProc.Id)). Opening http://127.0.0.1:3000"
Write-Host 'To stop cleanly, run: D:\my_coding_apps\jarvis\scripts\stop-jarvis.ps1'
Start-Process 'http://127.0.0.1:3000'
