<#
.SYNOPSIS
Global emergency kill switch listener for Jarvis (Ctrl+Alt+Shift+K).
Immediately invokes scripts\panic-stop.ps1 when pressed from any Windows app.
#>
$ErrorActionPreference = 'Stop'
$PanicScript = 'D:\my_coding_apps\jarvis\scripts\panic-stop.ps1'

Add-Type @"
using System;
using System.Runtime.InteropServices;

public static class JarvisHotKey {
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    [DllImport("user32.dll")]
    public static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [StructLayout(LayoutKind.Sequential)]
    public struct MSG {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int ptX;
        public int ptY;
    }
}
"@

$MOD_ALT = 0x0001
$MOD_CONTROL = 0x0002
$MOD_SHIFT = 0x0004
$VK_K = 0x4B
$WM_HOTKEY = 0x0312
$HOTKEY_ID = 9001

$ok = [JarvisHotKey]::RegisterHotKey([IntPtr]::Zero, $HOTKEY_ID, $MOD_ALT -bor $MOD_CONTROL -bor $MOD_SHIFT, $VK_K)
if (-not $ok) {
    throw 'Failed to register global hotkey Ctrl+Alt+Shift+K (may already be in use).'
}

Write-Host 'Jarvis Panic Stop hotkey active: press Ctrl+Alt+Shift+K anywhere to kill Podman containers.'
try {
    $msg = New-Object JarvisHotKey+MSG
    while ([JarvisHotKey]::GetMessage([ref]$msg, [IntPtr]::Zero, 0, 0) -gt 0) {
        if ($msg.message -eq $WM_HOTKEY -and $msg.wParam.ToInt32() -eq $HOTKEY_ID) {
            Write-Host "[$(Get-Date -Format 'HH:mm:ss')] PANIC HOTKEY TRIGGERED!"
            $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $PanicScript
            Write-Host $out
        }
    }
} finally {
    [JarvisHotKey]::UnregisterHotKey([IntPtr]::Zero, $HOTKEY_ID) | Out-Null
}
