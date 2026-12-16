# MiniNet Browser — mouse, keyboard and windows of the whole Windows desktop, for AIs with a Full link.
# Protocol: one JSON request per line on stdin -> one JSON answer per line on stdout. Coordinates are real screen pixels.
$ErrorActionPreference = 'Stop'
try { [Console]::InputEncoding = [Text.Encoding]::UTF8; [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false) } catch {}
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class MNI {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern uint SendInput(uint n, INPUT[] i, int size);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] public struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public UNION u; }
  static void Go(INPUT x) { SendInput(1, new INPUT[] { x }, Marshal.SizeOf(typeof(INPUT))); }
  public static void Mouse(uint flags, int data) { var i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.mouseData = unchecked((uint)data); Go(i); }
  public static void Key(ushort vk, bool up) { var i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.dwFlags = up ? 2u : 0u; Go(i); }
  public static void Char(char c) { var i = new INPUT(); i.type = 1; i.u.ki.wScan = c; i.u.ki.dwFlags = 4; Go(i); i.u.ki.dwFlags = 6; Go(i); }
}
"@
[MNI]::SetProcessDPIAware() | Out-Null
$VK = @{ ctrl=0x11; control=0x11; alt=0x12; shift=0x10; win=0x5B; windows=0x5B; enter=0x0D; return=0x0D; tab=0x09; esc=0x1B; escape=0x1B; space=0x20; backspace=0x08; delete=0x2E; del=0x2E; insert=0x2D; home=0x24; end=0x23; pageup=0x21; pagedown=0x22; up=0x26; down=0x28; left=0x25; right=0x27; capslock=0x14; printscreen=0x2C }
for ($n = 1; $n -le 12; $n++) { $VK["f$n"] = 0x6F + $n }
function VkOf($k) { $k = $k.ToLower().Trim(); if ($VK.ContainsKey($k)) { return [uint16]$VK[$k] }; if ($k.Length -eq 1) { $c = [char]$k.ToUpper(); if ($c -match '[A-Z0-9]') { return [uint16][int]$c } }; throw "unknown key '$k'" }
$BTN = @{ left = @(2, 4); right = @(8, 16); middle = @(32, 64) }
function Win($title) {
  $w = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$title*" } | Select-Object -First 1
  if (-not $w) { $w = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -like "*$title*" } | Select-Object -First 1 }
  return $w
}
function Handle($q) {
  switch ($q.cmd) {
    'click' {
      [MNI]::SetCursorPos([int]$q.x, [int]$q.y) | Out-Null; Start-Sleep -Milliseconds 40
      $b = $BTN[$(if ($q.button) { [string]$q.button } else { 'left' })]; $times = $(if ($q.double) { 2 } else { 1 })
      for ($i = 0; $i -lt $times; $i++) { [MNI]::Mouse($b[0], 0); [MNI]::Mouse($b[1], 0); Start-Sleep -Milliseconds 60 }
      return @{ ok = $true }
    }
    'move' { [MNI]::SetCursorPos([int]$q.x, [int]$q.y) | Out-Null; return @{ ok = $true } }
    'scroll' { if ($q.x -ne $null) { [MNI]::SetCursorPos([int]$q.x, [int]$q.y) | Out-Null }; [MNI]::Mouse(0x800, [int](120 * [int]$q.amount)); return @{ ok = $true } }
    'type' { foreach ($c in ([string]$q.text).ToCharArray()) { if ($c -eq "`n") { [MNI]::Key(0x0D, $false); [MNI]::Key(0x0D, $true) } elseif ($c -ne "`r") { [MNI]::Char($c) }; Start-Sleep -Milliseconds 8 }; return @{ ok = $true } }
    'key' {
      $parts = ([string]$q.keys).Split('+') | ForEach-Object { VkOf $_ }
      $times = [Math]::Max(1, [Math]::Min(50, [int]$(if ($q.repeat) { $q.repeat } else { 1 })))
      for ($r = 0; $r -lt $times; $r++) { foreach ($k in $parts) { [MNI]::Key($k, $false) }; [array]::Reverse($parts); foreach ($k in $parts) { [MNI]::Key($k, $true) }; [array]::Reverse($parts); Start-Sleep -Milliseconds 30 }
      return @{ ok = $true }
    }
    'windows' { return @{ ok = $true; windows = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object { @{ app = $_.ProcessName; title = $_.MainWindowTitle } }) } }
    'focus' {
      $w = Win ([string]$q.title); if (-not $w) { return @{ ok = $false; error = "no open window matches '$($q.title)'" } }
      if ([MNI]::IsIconic($w.MainWindowHandle)) { [MNI]::ShowWindow($w.MainWindowHandle, 9) | Out-Null }
      [MNI]::Key(0x12, $false); [MNI]::Key(0x12, $true)   # Windows lets a program bring a window forward after a key press
      $ok = [MNI]::SetForegroundWindow($w.MainWindowHandle); return @{ ok = $ok; app = $w.ProcessName; title = $w.MainWindowTitle }
    }
    'open' {
      $app = [string]$q.app
      try { Start-Process $app; return @{ ok = $true; started = $app } } catch {}
      $lnk = Get-ChildItem "$env:ProgramData\Microsoft\Windows\Start Menu", "$env:APPDATA\Microsoft\Windows\Start Menu", "$env:USERPROFILE\Desktop", "$env:PUBLIC\Desktop" -Recurse -Include *.lnk, *.url -ErrorAction SilentlyContinue | Where-Object { $_.BaseName -like "*$app*" } | Sort-Object { $_.BaseName.Length } | Select-Object -First 1
      if ($lnk) { Start-Process $lnk.FullName; return @{ ok = $true; started = $lnk.BaseName } }
      return @{ ok = $false; error = "could not find an app called '$app'" }
    }
    'front' { $h = [MNI]::GetForegroundWindow(); $fp = [uint32]0; [void][MNI]::GetWindowThreadProcessId($h, [ref]$fp); $pr = Get-Process -Id $fp -ErrorAction SilentlyContinue; return @{ ok = $true; app = $(if ($pr) { $pr.ProcessName } else { '' }); title = $(if ($pr) { $pr.MainWindowTitle } else { '' }) } }
    'ping' { return @{ ok = $true } }
    default { return @{ ok = $false; error = 'unknown command ' + $q.cmd } }
  }
}
while ($true) {
  $line = [Console]::In.ReadLine(); if ($null -eq $line) { break }; if (-not $line.Trim()) { continue }
  $q = $null
  try { $q = $line | ConvertFrom-Json; $r = Handle $q } catch { $r = @{ ok = $false; error = $_.Exception.Message } }
  if ($q -and $q.id) { $r.id = $q.id }
  [Console]::Out.WriteLine(($r | ConvertTo-Json -Compress -Depth 5)); [Console]::Out.Flush()
}
