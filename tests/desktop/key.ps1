# Presses one key in the web page of one Nagi process, by posting it to that page's
# own window, as a keyboard would reach it. A key pressed over the debugging port
# never gets to the window, so it cannot show that a changed shortcut works in a page.
# Nothing is sent to whatever else is on screen.
param([Parameter(Mandatory)][int]$ProcessId, [Parameter(Mandatory)][int]$Key, [Parameter(Mandatory)][string]$Data, [switch]$OwnChromium)
. (Join-Path $PSScriptRoot 'compiled.ps1')
Add-Compiled @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class NagiKey {
  public delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each e, IntPtr p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, int[] rect);
  /// Nagi's own Chromium draws pages and interfaces from one process. An interface fills its
  /// window, and a page never does.
  public static List<IntPtr> Smaller(List<IntPtr> all) {
    Func<IntPtr, long> room = h => {
      var r = new int[4]; GetWindowRect(h, r); return (long)(r[2] - r[0]) * (r[3] - r[1]);
    };
    long most = 0;
    foreach (var h in all) most = Math.Max(most, room(h));
    return all.FindAll(h => room(h) > 10000 && room(h) < most);
  }
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);
  public static List<IntPtr> Pages(int process) {
    var found = new List<IntPtr>();
    EnumWindows((top, p) => {
      uint id; GetWindowThreadProcessId(top, out id);
      if (id != process) return true;
      EnumChildWindows(top, (h, q) => {
        var kind = new StringBuilder(64); GetClassName(h, kind, 64);
        if (kind.ToString().StartsWith("Chrome_WidgetWin") && IsWindowVisible(h)) found.Add(h);
        return true;
      }, IntPtr.Zero);
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
# One look at the processes, since each look takes seconds on a busy computer.
$pages = if ($OwnChromium) { @($ProcessId) } else { @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" |
  Where-Object { $_.CommandLine -like "*$Data\pages*" } | ForEach-Object { $_.ProcessId }) }
$sent = 0
$windows = [NagiKey]::Pages($ProcessId)
if ($OwnChromium) { $windows = [NagiKey]::Smaller($windows) }
foreach ($window in $windows) {
  [uint32]$owner = 0
  [void][NagiKey]::GetWindowThreadProcessId($window, [ref]$owner)
  if ($pages -notcontains $owner) { continue }
  $scan = [NagiKey]::MapVirtualKey($Key, 0)
  [void][NagiKey]::PostMessage($window, 0x100, [IntPtr]$Key, [IntPtr](1 -bor ($scan -shl 16)))
  [void][NagiKey]::PostMessage($window, 0x101, [IntPtr]$Key, [IntPtr](0xC0000001 -bor ($scan -shl 16)))
  $sent++
}
Write-Output $sent
