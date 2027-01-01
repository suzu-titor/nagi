# Acts on the main window of one process, so no other window is ever touched.
#   back   size it and move it off-screen without activating it
#   shot   save a picture of the window, including its web pages
#   close  ask it to close, as the close button does
#   place  move it, so that its inside begins at -X and -Y
#   list   the name of each window
#   size   how wide and high its inside is, in physical pixels
#   kids   each child view: class, place and size, in physical pixels
# One beside the main window is named by -Name, as the taskbar shows it.
param(
  [Parameter(Mandatory)][int]$ProcessId,
  [Parameter(Mandatory)][ValidateSet('back', 'shot', 'close', 'place', 'list', 'size', 'kids')][string]$Do,
  [string]$Out,
  [string]$Name = 'nagi',
  [int]$X = 0,
  [int]$Y = 0,
  [int]$Width = 1280,
  [int]$Height = 800
)
$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.Drawing;
using System.Text;
using System.Runtime.InteropServices;

public static class NagiTestWindow {
  delegate bool Visit(IntPtr window, IntPtr data);
  struct Rect { public int Left, Top, Right, Bottom; }

  [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int what, out Rect rect, int size);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr context, uint flags);

  public static string[] Names(uint process) {
    var all = new System.Collections.Generic.List<string>();
    EnumWindows((window, data) => {
      uint owner;
      GetWindowThreadProcessId(window, out owner);
      var title = new StringBuilder(128);
      if (owner != process || !IsWindowVisible(window)) return true;
      GetWindowTextW(window, title, title.Capacity);
      if (title.Length > 0) all.Add(title.ToString());
      return true;
    }, IntPtr.Zero);
    return all.ToArray();
  }

  public static int[] Inside(IntPtr window) {
    Rect inside;
    GetClientRect(window, out inside);
    return new[] { inside.Right, inside.Bottom };
  }

  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr data);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr window, ref Point point);
  struct Point { public int X, Y; }

  public static string[] Kids(IntPtr window) {
    var all = new System.Collections.Generic.List<string>();
    Rect outer, inside;
    GetWindowRect(window, out outer);
    GetClientRect(window, out inside);
    all.Add(string.Format("window dpi={0} outer={1}x{2} client={3}x{4} at={5},{6} maxtrack={7}x{8}", GetDpiForWindow(window), outer.Right - outer.Left, outer.Bottom - outer.Top, inside.Right, inside.Bottom, outer.Left, outer.Top, GetSystemMetrics(78), GetSystemMetrics(79)));
    EnumChildWindows(window, (child, data) => {
      var name = new StringBuilder(128);
      GetClassNameW(child, name, name.Capacity);
      Rect box, client;
      GetWindowRect(child, out box);
      GetClientRect(child, out client);
      var at = new Point { X = box.Left, Y = box.Top };
      ScreenToClient(window, ref at);
      all.Add(string.Format("{0} at={1},{2} size={3}x{4} client={5}x{6} visible={7}", name, at.X, at.Y, box.Right - box.Left, box.Bottom - box.Top, client.Right, client.Bottom, IsWindowVisible(child)));
      return true;
    }, IntPtr.Zero);
    return all.ToArray();
  }

  public static void Place(IntPtr window, int x, int y) {
    SetWindowPos(window, IntPtr.Zero, x, y, 0, 0, 0x0001 | 0x0010 | 0x0400);
  }

  public static IntPtr Find(uint process, string name) {
    SetProcessDpiAwarenessContext(new IntPtr(-4));
    IntPtr found = IntPtr.Zero;
    EnumWindows((window, data) => {
      uint owner;
      GetWindowThreadProcessId(window, out owner);
      var title = new StringBuilder(128);
      if (owner != process || !IsWindowVisible(window)) return true;
      GetWindowTextW(window, title, title.Capacity);
      if (title.ToString() != name) return true;
      found = window;
      return false;
    }, IntPtr.Zero);
    return found;
  }

  // 1280 by 800, unless asked otherwise, at any display scale, even on a smaller screen such as CI's.
  public static void Back(IntPtr window, int width, int height) {
    if (IsIconic(window)) ShowWindow(window, 4);
    double scale = GetDpiForWindow(window) / 96.0;
    // Behind everything, not activated, and not clamped to the screen's size.
    SetWindowPos(window, new IntPtr(1), -6000, 100, (int)(width * scale), (int)(height * scale), 0x0010 | 0x0400);
  }

  public static void Close(IntPtr window) { PostMessageW(window, 0x0010, IntPtr.Zero, IntPtr.Zero); }

  public static void Save(IntPtr window, string file) {
    Rect r, seen;
    GetWindowRect(window, out r);
    // Windows adds an invisible edge for resizing, which would come out black.
    if (DwmGetWindowAttribute(window, 9, out seen, 16) != 0) seen = r;
    using (var bitmap = new Bitmap(r.Right - r.Left, r.Bottom - r.Top)) {
      using (var graphics = Graphics.FromImage(bitmap)) {
        var context = graphics.GetHdc();
        PrintWindow(window, context, 2);
        graphics.ReleaseHdc(context);
      }
      var part = new Rectangle(seen.Left - r.Left, seen.Top - r.Top, seen.Right - seen.Left, seen.Bottom - seen.Top);
      using (var picture = bitmap.Clone(part, bitmap.PixelFormat)) picture.Save(file);
    }
  }
}
'@

# Compiling takes seconds on a busy computer, so each version of the code above is compiled once.
$sha = [Security.Cryptography.SHA256]::Create()
$hash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($source))).Replace('-', '').Substring(0, 16)
$cache = Join-Path $PSScriptRoot '..\..\node_modules\.cache\nagi-desktop-tests'
$library = Join-Path $cache "$hash.dll"
if (-not (Test-Path $library)) {
  $null = New-Item -ItemType Directory -Force $cache
  $own = Join-Path $cache "$hash-$PID.dll"
  Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition $source -OutputAssembly $own
  # Another test may have been first. Then that one is used.
  try { Move-Item $own $library } catch { Remove-Item $own -ErrorAction SilentlyContinue }
}
Add-Type -AssemblyName System.Drawing
Add-Type -Path (Resolve-Path $library).Path

# The window appears a moment after the process starts.
$deadline = (Get-Date).AddSeconds(30)
do {
  $window = [NagiTestWindow]::Find($ProcessId, $Name)
  if ($window -ne [IntPtr]::Zero) { break }
  Start-Sleep -Milliseconds 15
} while ((Get-Date) -lt $deadline)
if ($window -eq [IntPtr]::Zero) {
  [Console]::Error.WriteLine("No window named $Name belongs to process $ProcessId.")
  exit 1
}

switch ($Do) {
  'back' { [NagiTestWindow]::Back($window, $Width, $Height) }
  'shot' { [NagiTestWindow]::Save($window, $Out) }
  'place' { [NagiTestWindow]::Place($window, $X, $Y) }
  'list' { [NagiTestWindow]::Names($ProcessId) }
  'size' { [NagiTestWindow]::Inside($window) }
  'kids' { [NagiTestWindow]::Kids($window) }
  'close' { [NagiTestWindow]::Close($window) }
}
