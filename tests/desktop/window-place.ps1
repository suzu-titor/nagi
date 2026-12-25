# Where one window of one process is, found by the start of its title, in the screen's own pixels.
# With -X, -Y, -Width and -Height it is moved there first, without being activated.
# Prints one line of JSON, or nothing when there is no such window.
param(
  [Parameter(Mandatory)][int]$ProcessId, [Parameter(Mandatory)][string]$Title,
  [int]$X, [int]$Y, [int]$Width, [int]$Height
)
. (Join-Path $PSScriptRoot 'compiled.ps1')
Add-Compiled @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class NagiPlace {
  public delegate bool Each(IntPtr h, IntPtr p);
  public struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int t, uint f);
  public static IntPtr Find(int process, string title) {
    SetProcessDpiAwarenessContext(new IntPtr(-4));
    var found = IntPtr.Zero;
    EnumWindows((h, p) => {
      uint id; GetWindowThreadProcessId(h, out id);
      var text = new StringBuilder(256); GetWindowTextW(h, text, 256);
      if (id != process || !IsWindowVisible(h) || !text.ToString().StartsWith(title)) return true;
      found = h; return false;
    }, IntPtr.Zero);
    return found;
  }
  public static void Move(IntPtr h, int x, int y, int w, int t) { SetWindowPos(h, IntPtr.Zero, x, y, w, t, 0x0014); }
  public static string Say(IntPtr h) {
    Rect r; GetWindowRect(h, out r);
    return string.Format("{{\"x\":{0},\"y\":{1},\"width\":{2},\"height\":{3},\"front\":{4}}}",
      r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top, h == GetForegroundWindow() ? "true" : "false");
  }
}
'@
$window = [NagiPlace]::Find($ProcessId, $Title)
if ($window -eq [IntPtr]::Zero) { return }
if ($PSBoundParameters.ContainsKey('Width')) { [NagiPlace]::Move($window, $X, $Y, $Width, $Height) }
Write-Output ([NagiPlace]::Say($window))
