# What lies on the whole screen: a picture of it, and every visible window from the front to the
# back. Only for throw-away machines, as it shows whatever else is open.
param([Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class Desk {
  delegate bool Each(IntPtr h, IntPtr p);
  [StructLayout(LayoutKind.Sequential)] struct Box { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Box b);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static List<string> All() {
    var all = new List<string>();
    EnumWindows((h, p) => {
      if (!IsWindowVisible(h)) return true;
      Box b; GetWindowRect(h, out b);
      uint pid; GetWindowThreadProcessId(h, out pid);
      var name = new StringBuilder(200); GetWindowText(h, name, 200);
      var kind = new StringBuilder(200); GetClassName(h, kind, 200);
      string of; try { of = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { of = "?"; }
      all.Add(string.Format("{0},{1} to {2},{3}  {4} {5}  {6}  \"{7}\"  style {8:x}", b.L, b.T, b.R, b.B, of, pid, kind, name, GetWindowLong(h, -20)));
      return true;
    }, IntPtr.Zero);
    return all;
  }
}
'@
[void][Desk]::SetProcessDPIAware()
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$picture = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height
$brush = [System.Drawing.Graphics]::FromImage($picture)
$brush.CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size)
$picture.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
[Desk]::All()
