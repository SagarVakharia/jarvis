<#
.SYNOPSIS
Jarvis v2 Always-On Daemon (Single-instance System Tray + Watchdog + Global Hotkeys)
- Ctrl+Shift+J      : Open / summon Jarvis UI (http://127.0.0.1:3000)
- Ctrl+Alt+Shift+K  : Panic Stop (kills running Podman containers immediately)
- RAM-aware standby : Keeps UI + watchdog resident (~100 MB); Ollama unloads after 10m idle
#>
$ErrorActionPreference = 'SilentlyContinue'

$AppDir = 'D:\my_coding_apps\jarvis'
$NodeExe = 'C:\Program Files\nodejs\node.exe'
$VoicePy = 'D:\Jarvis\voice-venv\Scripts\python.exe'
$OllamaExe = "$env:LOCALAPPDATA\Programs\Ollama\ollama.exe"
$PanicScript = "$AppDir\scripts\panic-stop.ps1"

# Enforce single instance
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\JarvisLocalDaemonV2', [ref]$createdNew)
if (-not $createdNew) {
    Start-Process 'http://127.0.0.1:3000'
    exit 0
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# Shared ephemeral per-session token (never stored on disk)
$rngBytes = New-Object byte[] 24
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($rngBytes)
$rng.Dispose()
$script:VoiceToken = ($rngBytes | ForEach-Object { $_.ToString('x2') }) -join ''
$env:JARVIS_VOICE_TOKEN = $script:VoiceToken

$script:NextProc = $null
$script:VoiceProc = $null
$script:OllamaProc = $null
$script:WakeProc = $null
$script:WakePauseFlag = 'D:\Jarvis\data\wake.paused'

function Test-PortListening([int]$Port) {
    $line = netstat -ano | findstr "LISTENING" | findstr "127.0.0.1:$Port "
    return [bool]$line
}

function Start-OllamaService {
    if (Test-PortListening 11434) { return }
    if (-not (Test-Path $OllamaExe)) { return }
    $env:OLLAMA_HOST = '127.0.0.1:11434'
    $env:OLLAMA_MODELS = 'D:\Jarvis\models\ollama'
    $env:OLLAMA_MAX_LOADED_MODELS = '1'
    $env:OLLAMA_NUM_PARALLEL = '1'
    $env:OLLAMA_KEEP_ALIVE = '10m'
    $env:OLLAMA_FLASH_ATTENTION = '0'
    $env:OLLAMA_KV_CACHE_TYPE = 'f16'
    $env:OLLAMA_ORIGINS = 'http://127.0.0.1:3000'
    $env:OLLAMA_NO_CLOUD = 'true'
    $env:OLLAMA_VULKAN = 'false'
    $env:OLLAMA_LLM_LIBRARY = 'cuda_v12'
    $script:OllamaProc = Start-Process -FilePath $OllamaExe -ArgumentList 'serve' -PassThru -WindowStyle Hidden
}

function Start-VoiceService {
    if (Test-PortListening 3001) { return }
    if (-not (Test-Path $VoicePy)) { return }
    $env:JARVIS_VOICE_TOKEN = $script:VoiceToken
    $script:VoiceProc = Start-Process -FilePath $VoicePy -ArgumentList "$AppDir\scripts\voice-server.py" -PassThru -WindowStyle Hidden
}

function Start-NextService {
    if (Test-PortListening 3000) { return }
    if (-not (Test-Path $NodeExe)) { return }
    $env:JARVIS_VOICE_TOKEN = $script:VoiceToken
    $script:NextProc = Start-Process -FilePath $NodeExe -ArgumentList 'node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','3000' -WorkingDirectory $AppDir -PassThru -WindowStyle Hidden
}

function Start-WakeService {
    if ($script:WakeProc -and -not $script:WakeProc.HasExited) { return }
    if (-not (Test-Path $VoicePy)) { return }
    $env:JARVIS_VOICE_TOKEN = $script:VoiceToken
    $script:WakeProc = Start-Process -FilePath $VoicePy -ArgumentList "$AppDir\scripts\wake-daemon.py" -PassThru -WindowStyle Hidden
}

function Ensure-AllServices {
    Start-OllamaService
    Start-VoiceService
    Start-NextService
    Start-WakeService
}

function Stop-ManagedServices {
    if ($script:WakeProc -and -not $script:WakeProc.HasExited) {
        Stop-Process -Id $script:WakeProc.Id -Force -ErrorAction SilentlyContinue
    }
    if ($script:NextProc -and -not $script:NextProc.HasExited) {
        Stop-Process -Id $script:NextProc.Id -Force -ErrorAction SilentlyContinue
    }
    if ($script:VoiceProc -and -not $script:VoiceProc.HasExited) {
        Stop-Process -Id $script:VoiceProc.Id -Force -ErrorAction SilentlyContinue
    }
    foreach ($port in 3000, 3001) {
        $lines = netstat -ano | findstr "LISTENING" | findstr ":$port "
        foreach ($line in $lines) {
            $procId = ($line.Trim() -split '\s+')[-1]
            if ($procId -match '^\d+$') {
                Stop-Process -Id ([int]$procId) -Force -ErrorAction SilentlyContinue
            }
        }
    }
}

# Initial boot
Ensure-AllServices

# Global hotkeys helper via hidden WinForms window
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public class JarvisHotkeyWindow : NativeWindow {
    public event Action OnSummon;
    public event Action OnPanic;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    private const int WM_HOTKEY = 0x0312;
    private const uint MOD_ALT = 0x0001;
    private const uint MOD_CONTROL = 0x0002;
    private const uint MOD_SHIFT = 0x0004;
    private const uint VK_J = 0x4A;
    private const uint VK_K = 0x4B;
    private const int ID_SUMMON = 9101;
    private const int ID_PANIC = 9102;

    public JarvisHotkeyWindow() {
        CreateHandle(new CreateParams());
        RegisterHotKey(Handle, ID_SUMMON, MOD_CONTROL | MOD_SHIFT, VK_J);
        RegisterHotKey(Handle, ID_PANIC, MOD_CONTROL | MOD_ALT | MOD_SHIFT, VK_K);
    }

    protected override void WndProc(ref Message m) {
        if (m.Msg == WM_HOTKEY) {
            int id = m.WParam.ToInt32();
            if (id == ID_SUMMON && OnSummon != null) OnSummon();
            if (id == ID_PANIC && OnPanic != null) OnPanic();
        }
        base.WndProc(ref m);
    }

    public void DisposeHotkeys() {
        UnregisterHotKey(Handle, ID_SUMMON);
        UnregisterHotKey(Handle, ID_PANIC);
        DestroyHandle();
    }
}
"@

$hotkeyWin = New-Object JarvisHotkeyWindow
$hotkeyWin.add_OnSummon({ Start-Process 'http://127.0.0.1:3000' })
$hotkeyWin.add_OnPanic({
    & $PanicScript | Out-Null
})

# Build system tray icon & menu
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = [System.Drawing.SystemIcons]::Shield
$tray.Text = 'Jarvis Local (127.0.0.1:3000) — Ctrl+Shift+J'
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$itemOpen = $menu.Items.Add('Open Jarvis (Ctrl+Shift+J)')
$itemWakeToggle = $menu.Items.Add('Pause Wake Mic')
$itemRestart = $menu.Items.Add('Restart Services')
$itemPanic = $menu.Items.Add('PANIC STOP (Ctrl+Alt+Shift+K)')
[void]$menu.Items.Add('-')
$itemQuit = $menu.Items.Add('Quit Jarvis')
$tray.ContextMenuStrip = $menu

$itemOpen.add_Click({ Start-Process 'http://127.0.0.1:3000' })
$tray.add_DoubleClick({ Start-Process 'http://127.0.0.1:3000' })
$itemWakeToggle.add_Click({
    if (Test-Path $script:WakePauseFlag) {
        Remove-Item $script:WakePauseFlag -Force -ErrorAction SilentlyContinue
        $itemWakeToggle.Text = 'Pause Wake Mic'
        $tray.ShowBalloonTip(1500, 'Jarvis Wake Mic', 'Listening for "Wake Jarvis".', [System.Windows.Forms.ToolTipIcon]::Info)
    } else {
        New-Item -ItemType File -Path $script:WakePauseFlag -Force | Out-Null
        $itemWakeToggle.Text = 'Resume Wake Mic'
        $tray.ShowBalloonTip(1500, 'Jarvis Wake Mic', 'Paused.', [System.Windows.Forms.ToolTipIcon]::Warning)
    }
})
$itemRestart.add_Click({
    Stop-ManagedServices
    Start-Sleep -Seconds 1
    Ensure-AllServices
    $tray.ShowBalloonTip(2000, 'Jarvis Local', 'Services restarted on 127.0.0.1.', [System.Windows.Forms.ToolTipIcon]::Info)
})
$itemPanic.add_Click({
    & $PanicScript | Out-Null
    $tray.ShowBalloonTip(2500, 'Jarvis PANIC STOP', 'Containers killed if running.', [System.Windows.Forms.ToolTipIcon]::Warning)
})

# Watchdog timer (every 15 seconds)
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 15000
$timer.add_Tick({ Ensure-AllServices })
$timer.Start()

$itemQuit.add_Click({
    $timer.Stop()
    $hotkeyWin.DisposeHotkeys()
    $tray.Visible = $false
    Stop-ManagedServices
    [System.Windows.Forms.Application]::Exit()
})

$tray.ShowBalloonTip(2500, 'Jarvis Local Online', 'Press Ctrl+Shift+J anytime to summon Jarvis.', [System.Windows.Forms.ToolTipIcon]::Info)
[System.Windows.Forms.Application]::Run()
$mutex.ReleaseMutex()
$mutex.Dispose()
