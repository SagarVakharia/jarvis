$ErrorActionPreference = 'SilentlyContinue'
Write-Host 'Stopping Jarvis services...'

# Kill any running Podman containers (leave VM stopped to free RAM)
& 'C:\Program Files\RedHat\Podman\podman.exe' kill --all 2>$null | Out-Null

# Stop listeners on 3000 and 3001
foreach ($port in 3000, 3001) {
    $lines = netstat -ano | findstr "LISTENING" | findstr ":$port "
    foreach ($line in $lines) {
        $parts = ($line.Trim() -split '\s+')
        $procId = $parts[-1]
        if ($procId -match '^\d+$') {
            Stop-Process -Id ([int]$procId) -Force -ErrorAction SilentlyContinue
            Write-Host "Stopped PID $procId (port $port)"
        }
    }
}

Write-Host 'Jarvis UI and voice server stopped. (Ollama left running to avoid cold HDD reload; stop with: Stop-Process -Name ollama,llama-server -Force)'
