# Bob computer-control helper. Input: JSON in env BOB_CTL {action:'click'|'type'|'keys'|'scroll'|'focus'|'windows', x,y,button,double,text,keys,amount,title}
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class U32 {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
"@
[void][U32]::SetProcessDPIAware()
$c = $env:BOB_CTL | ConvertFrom-Json
function Click($down, $up, $n) { for ($i = 0; $i -lt $n; $i++) { [U32]::mouse_event($down,0,0,0,[UIntPtr]::Zero); [U32]::mouse_event($up,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60 } }
function FgTitle { $sb = New-Object System.Text.StringBuilder 512; [void][U32]::GetWindowText([U32]::GetForegroundWindow(), $sb, 512); $sb.ToString() }
# ponytail: "visible windows" = processes with a titled main window (no full EnumWindows walk)
function Wins { @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object { [pscustomobject]@{ T = $_.MainWindowTitle; P = $_.ProcessName; Id = $_.Id; H = $_.MainWindowHandle } }) }
function WinList { (Wins | ForEach-Object { "$($_.T) [$($_.P)]" }) -join "`n" }
function Has($a, $b) { $a.IndexOf($b, [StringComparison]::OrdinalIgnoreCase) -ge 0 }
# Bring the first window whose title contains $q to the front. Returns $true when it really is the foreground.
function FocusTitle($q) {
  $m = Wins | Where-Object { (Has $_.T $q) -and $_.T -ne 'Bob' } | Select-Object -First 1
  if (-not $m) { return $false }
  if ([U32]::IsIconic($m.H)) { [void][U32]::ShowWindow($m.H, 9) }
  $ok = $false
  try { $ok = (New-Object -ComObject WScript.Shell).AppActivate([int]$m.Id) } catch {}
  if (-not $ok -or -not (Has (FgTitle) $q)) {
    # Windows blocks SetForegroundWindow from background processes unless a key was just pressed: tap ALT first
    [U32]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [U32]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    [void][U32]::SetForegroundWindow($m.H)
  }
  Start-Sleep -Milliseconds 300
  return (Has (FgTitle) $q)
}
# Keys/clicks go to the app Bob is working in (target), never to Bob itself; refuse to send otherwise.
if ($c.action -in 'type', 'keys', 'click') {
  $tg = [string]$c.target
  if ($tg -and -not (Has (FgTitle) $tg)) { [void](FocusTitle $tg) }
  $fg = FgTitle
  if (($tg -and -not (Has $fg $tg)) -or $fg -eq 'Bob') {
    "NOT SENT: the foreground window is '$fg'" + $(if ($tg) { ", not '$tg'" } else { '' }) + ". Call focus_window with the app's title first."
    exit 0
  }
}
switch ($c.action) {
  'click' {
    [void][U32]::SetCursorPos([int]$c.x, [int]$c.y); Start-Sleep -Milliseconds 50
    $n = 1; if ($c.double) { $n = 2 }
    if ($c.button -eq 'right') { Click 0x8 0x10 $n } else { Click 0x2 0x4 $n }
    "clicked $($c.button) at $($c.x),$($c.y)"
  }
  'move' { [void][U32]::SetCursorPos([int]$c.x, [int]$c.y); "moved to $($c.x),$($c.y)" }
  'type' {
    # escape SendKeys metacharacters; newline -> Enter
    $t = [regex]::Replace([string]$c.text, '[+^%~(){}\[\]]', { param($m) '{' + $m.Value + '}' })
    $t = $t -replace "`r?`n", '{ENTER}'
    $fg = FgTitle
    [System.Windows.Forms.SendKeys]::SendWait($t); "typed $(([string]$c.text).Length) chars (focused window: '$fg')"
  }
  'keys' { $fg = FgTitle; [System.Windows.Forms.SendKeys]::SendWait([string]$c.keys); "pressed $($c.keys) (focused window: '$fg')" }
  'windows' { $l = WinList; if ($l) { $l } else { '(no visible windows)' } }
  'focus' {
    $q = [string]$c.title
    $m = Wins | Where-Object { $_.T.IndexOf($q, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object -First 1
    if (-not $m) { "not found: no visible window title contains '$q'. Visible windows:`n$(WinList)" }
    elseif (FocusTitle $q) { "focused: $($m.T)" }
    else { "not focused: tried '$($m.T)' but the foreground window is '$(FgTitle)'." }
  }
  'scroll' {
    [void][U32]::SetCursorPos([int]$c.x, [int]$c.y); Start-Sleep -Milliseconds 50
    # amount > 0 scrolls down, < 0 up (notches)
    [U32]::mouse_event(0x800,0,0,[int](-120 * [int]$c.amount),[UIntPtr]::Zero); "scrolled $($c.amount)"
  }
  'pos' { $p = [System.Windows.Forms.Cursor]::Position; "$($p.X),$($p.Y)" }
  default { throw "unknown action $($c.action)" }
}
