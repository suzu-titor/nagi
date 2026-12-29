# Asks the real window of one process about its frame, and acts on it the way Windows does.
# Prints one line of JSON. Coordinates are physical pixels of the window's client area.
#   info    rectangles, styles, scale, whether it is maximized or minimized, and where the
#           page corners are
#   watch   for some milliseconds, whether the corners stay on the pages while those move
#   hit     what WM_NCHITTEST answers at each point, following HTTRANSPARENT as Windows does
#   place   move and size it without activating it; top keeps it above other windows
#   sys     a system command, such as maximize
#   post    a non-client mouse message to whatever is at a point
#   mouse   real pointer input; only used when nobody is at the computer
#   keys    a real key chord; only used when nobody is at the computer
#   shot    a picture of the screen where the window is, only while it is in front
#   idle    milliseconds since the last input of any kind
param(
  [Parameter(Mandatory)][int]$ProcessId,
  [Parameter(Mandatory)][string]$Do,
  # Base64 of a JSON object, so no quoting can go wrong on the way.
  [string]$With = 'e30='
)
$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Text;
using System.Runtime.InteropServices;
using System.Threading;

public static class NagiFrame {
  delegate bool Visit(IntPtr window, IntPtr data);
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint Size; public uint Time; }
  [StructLayout(LayoutKind.Sequential)] struct MonitorInfo { public int Size; public Rect Monitor, Work; public uint Flags; }
  [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KeyInput { public ushort vk, scan; public uint flags, time; public IntPtr extra; public uint pad1, pad2; }
  [StructLayout(LayoutKind.Explicit)] struct Union { [FieldOffset(0)] public MouseInput mouse; [FieldOffset(0)] public KeyInput key; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Union u; }

  [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr window, int index);
  [DllImport("user32.dll")] static extern int GetWindowRgn(IntPtr window, IntPtr region);
  [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int l, int t, int r, int b);
  [DllImport("gdi32.dll")] static extern bool PtInRegion(IntPtr region, int x, int y);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr region);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfoW(IntPtr monitor, ref MonitorInfo info);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput last);
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int what, out Rect value, int size);

  public static void Aware() { SetProcessDpiAwarenessContext(new IntPtr(-4)); }

  public static IntPtr Find(uint process) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((window, data) => {
      uint owner;
      GetWindowThreadProcessId(window, out owner);
      if (owner != process || !IsWindowVisible(window)) return true;
      var title = new StringBuilder(64);
      GetWindowTextW(window, title, title.Capacity);
      if (title.ToString() != "nagi") return true;
      found = window;
      return false;
    }, IntPtr.Zero);
    return found;
  }

  static string ClassName(IntPtr window) {
    var name = new StringBuilder(128);
    GetClassNameW(window, name, name.Capacity);
    return name.ToString();
  }

  static Point Origin(IntPtr window) {
    var p = new Point();
    ClientToScreen(window, ref p);
    return p;
  }

  static string Box(Rect r) { return "[" + r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom + "]"; }

  public static string Info(IntPtr window) {
    Rect outer, client, frame;
    GetWindowRect(window, out outer);
    GetClientRect(window, out client);
    DwmGetWindowAttribute(window, 9, out frame, Marshal.SizeOf(typeof(Rect)));
    var origin = Origin(window);
    var screen = new Rect { Left = origin.X, Top = origin.Y, Right = origin.X + client.Right, Bottom = origin.Y + client.Bottom };
    var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
    GetMonitorInfoW(MonitorFromWindow(window, 2), ref info);
    var overlay = "null";
    for (var child = GetWindow(window, 5); child != IntPtr.Zero; child = GetWindow(child, 2)) {
      if (ClassName(child) != "NAGI_FRAME") continue;
      Rect r;
      GetWindowRect(child, out r);
      overlay = "{\"visible\":" + (IsWindowVisible(child) ? "true" : "false") + ",\"rect\":" + Box(r) + "}";
      break;
    }
    var corners = new List<string>();
    for (var child = GetWindow(window, 5); child != IntPtr.Zero; child = GetWindow(child, 2)) {
      if (ClassName(child) != "NAGI_CORNER" || !IsWindowVisible(child)) continue;
      Rect r;
      GetWindowRect(child, out r);
      corners.Add(Box(new Rect { Left = r.Left - origin.X, Top = r.Top - origin.Y, Right = r.Right - origin.X, Bottom = r.Bottom - origin.Y }));
    }
    var title = new StringBuilder(64);
    GetWindowTextW(window, title, title.Capacity);
    return "{\"window\":" + Box(outer) + ",\"client\":" + Box(screen) + ",\"frame\":" + Box(frame) +
      ",\"monitor\":" + Box(info.Monitor) + ",\"work\":" + Box(info.Work) +
      ",\"style\":" + GetWindowLongPtr(window, -16).ToInt64() + ",\"dpi\":" + GetDpiForWindow(window) +
      ",\"maximized\":" + (IsZoomed(window) ? "true" : "false") + ",\"minimized\":" + (IsIconic(window) ? "true" : "false") +
      ",\"foreground\":" + (GetForegroundWindow() == window ? "true" : "false") +
      ",\"title\":\"" + title + "\",\"overlay\":" + overlay + ",\"corners\":[" + string.Join(",", corners.ToArray()) + "]}";
  }

  // The window that would get the pointer at a screen point, among this window and its children.
  static IntPtr Under(IntPtr parent, int x, int y, out long code) {
    for (var child = GetWindow(parent, 5); child != IntPtr.Zero; child = GetWindow(child, 2)) {
      if (!IsWindowVisible(child)) continue;
      Rect r;
      GetWindowRect(child, out r);
      if (x < r.Left || x >= r.Right || y < r.Top || y >= r.Bottom) continue;
      var region = CreateRectRgn(0, 0, 0, 0);
      var kind = GetWindowRgn(child, region);
      var outside = kind != 0 && !PtInRegion(region, x - r.Left, y - r.Top);
      DeleteObject(region);
      if (outside) continue;
      var found = Under(child, x, y, out code);
      if (found != IntPtr.Zero) return found;
    }
    code = SendMessageW(parent, 0x84, IntPtr.Zero, Pack(x, y)).ToInt64();
    return code == -1 ? IntPtr.Zero : parent;
  }

  static IntPtr Pack(int x, int y) { return new IntPtr(unchecked((int)(((y & 0xffff) << 16) | (x & 0xffff)))); }

  public static string Hit(IntPtr window, int[] xy) {
    var origin = Origin(window);
    var outer = new Rect();
    GetWindowRect(window, out outer);
    var answers = new List<string>();
    for (var i = 0; i + 1 < xy.Length; i += 2) {
      long code;
      var x = origin.X + xy[i];
      var y = origin.Y + xy[i + 1];
      var found = Under(window, x, y, out code);
      answers.Add("{\"code\":" + code + ",\"class\":\"" + (found == IntPtr.Zero ? "" : ClassName(found)) + "\"}");
    }
    return "[" + string.Join(",", answers.ToArray()) + "]";
  }

  public static void Place(IntPtr window, int x, int y, int width, int height, bool top) {
    if (IsIconic(window) || IsZoomed(window)) ShowWindow(window, 4);
    SetWindowPos(window, new IntPtr(top ? -1 : -2), x, y, width, height, 0x0010);
    if (!top) SetWindowPos(window, new IntPtr(1), 0, 0, 0, 0, 0x0013);
  }

  public static void Sys(IntPtr window, int command) { PostMessageW(window, 0x112, new IntPtr(command), IntPtr.Zero); }

  public static void Post(IntPtr window, int x, int y, uint message, int hit) {
    var origin = Origin(window);
    long code;
    var target = Under(window, origin.X + x, origin.Y + y, out code);
    if (target == IntPtr.Zero) target = window;
    PostMessageW(target, message, new IntPtr(hit), Pack(origin.X + x, origin.Y + y));
  }

  static void Button(uint flags) {
    var input = new Input[1];
    input[0].type = 0;
    input[0].u.mouse.flags = flags;
    SendInput(1, input, Marshal.SizeOf(typeof(Input)));
  }

  /// True when the window under the pointer belongs to this one. Guards every press.
  static bool Ours(IntPtr window, Point at) {
    return GetAncestor(WindowFromPoint(at), 2) == window;
  }

  // Steps are x, y, what: 0 move, 1 left down, 2 left up, 3 right down, 4 right up.
  public static string Mouse(IntPtr window, int[] steps, int delay, string shot) {
    Point before;
    GetCursorPos(out before);
    var origin = Origin(window);
    var pressed = false;
    for (var i = 0; i + 2 < steps.Length; i += 3) {
      var at = new Point { X = origin.X + steps[i], Y = origin.Y + steps[i + 1] };
      SetCursorPos(at.X, at.Y);
      // A move as input too, which is what starts and feeds a drag.
      Button(0x0001);
      var what = steps[i + 2];
      if ((what == 1 || what == 3) && !Ours(window, at)) return "{\"refused\":true}";
      if (what == 1) { Button(0x0002); pressed = true; }
      if (what == 2 && pressed) { Button(0x0004); pressed = false; }
      if (what == 3) Button(0x0008);
      if (what == 4) Button(0x0010);
      Thread.Sleep(delay);
    }
    if (pressed) Button(0x0004);
    Thread.Sleep(delay);
    // While the pointer still rests, so what it brings up is in the picture.
    if (shot.Length > 0) Shot(window, shot, 0);
    SetCursorPos(before.X, before.Y);
    return "{\"refused\":false}";
  }

  public static string Keys(IntPtr window, int[] keys) {
    if (GetForegroundWindow() != window) return "{\"refused\":true}";
    var inputs = new Input[keys.Length * 2];
    for (var i = 0; i < keys.Length; i++) {
      inputs[i].type = 1;
      inputs[i].u.key.vk = (ushort)keys[i];
      inputs[i].u.key.flags = keys[i] >= 0x21 && keys[i] <= 0x2E || keys[i] == 0x5B ? 1u : 0u;
      var j = keys.Length * 2 - 1 - i;
      inputs[j] = inputs[i];
      inputs[j].u.key.flags |= 2u;
    }
    SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(Input)));
    return "{\"refused\":false}";
  }

  public static void Shot(IntPtr window, string file, int margin) {
    // This reads the screen: never when something else is in front of the window.
    if (GetForegroundWindow() != window) return;
    Rect frame;
    DwmGetWindowAttribute(window, 9, out frame, Marshal.SizeOf(typeof(Rect)));
    var width = frame.Right - frame.Left + margin * 2;
    var height = frame.Bottom - frame.Top + margin * 2;
    using (var bitmap = new Bitmap(width, height)) {
      using (var graphics = Graphics.FromImage(bitmap))
        graphics.CopyFromScreen(frame.Left - margin, frame.Top - margin, 0, 0, new Size(width, height));
      bitmap.Save(file);
    }
  }

  // Looks again and again for a while: at how many places a page has been, and for how long at
  // most a corner lay anywhere but on a corner of a page.
  public static string Watch(IntPtr window, int ms) {
    Rect client;
    GetClientRect(window, out client);
    var places = new HashSet<string>();
    var clock = System.Diagnostics.Stopwatch.StartNew();
    double since = -1, longest = 0;
    int looks = 0, loose = 0;
    while (clock.ElapsedMilliseconds < ms) {
      var pages = new List<Rect>();
      var corners = new List<Rect>();
      for (var child = GetWindow(window, 5); child != IntPtr.Zero; child = GetWindow(child, 2)) {
        if (!IsWindowVisible(child)) continue;
        var name = ClassName(child);
        // A page is a window of WebView2's, or of Nagi's own Chromium.
        var page = name == "WRY_WEBVIEW" || name.StartsWith("Cef") || name.StartsWith("Chrome_WidgetWin");
        if (name != "NAGI_CORNER" && !page) continue;
        Rect r;
        GetWindowRect(child, out r);
        if (name == "NAGI_CORNER") corners.Add(r);
        else if (r.Right - r.Left < client.Right) { pages.Add(r); places.Add(Box(r)); }
      }
      var astray = corners.Exists(c => !pages.Exists(p =>
        (c.Left == p.Left || c.Right == p.Right) && (c.Top == p.Top || c.Bottom == p.Bottom)));
      looks++;
      var now = clock.Elapsed.TotalMilliseconds;
      if (astray) {
        loose++;
        if (since < 0) since = now;
        longest = Math.Max(longest, now - since);
      } else since = -1;
      Thread.Sleep(1);
    }
    return "{\"looks\":" + looks + ",\"loose\":" + loose + ",\"longest\":" + (int)longest + ",\"places\":" + places.Count + "}";
  }

  public static uint Idle() {
    var last = new LastInput { Size = 8 };
    GetLastInputInfo(ref last);
    return unchecked((uint)Environment.TickCount - last.Time);
  }
}
'@

$sha = [Security.Cryptography.SHA256]::Create()
$hash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($source))).Replace('-', '').Substring(0, 16)
$cache = Join-Path $PSScriptRoot '..\..\node_modules\.cache\nagi-desktop-tests'
$library = Join-Path $cache "$hash.dll"
if (-not (Test-Path $library)) {
  $null = New-Item -ItemType Directory -Force $cache
  $own = Join-Path $cache "$hash-$PID.dll"
  Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition $source -OutputAssembly $own
  try { Move-Item $own $library } catch { Remove-Item $own -ErrorAction SilentlyContinue }
}
Add-Type -AssemblyName System.Drawing
Add-Type -Path (Resolve-Path $library).Path
[NagiFrame]::Aware()

$a = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($With)) | ConvertFrom-Json
if ($Do -eq 'idle') { [NagiFrame]::Idle(); exit }

$deadline = (Get-Date).AddSeconds(30)
do {
  $window = [NagiFrame]::Find($ProcessId)
  if ($window -ne [IntPtr]::Zero) { break }
  Start-Sleep -Milliseconds 15
} while ((Get-Date) -lt $deadline)
if ($window -eq [IntPtr]::Zero) {
  [Console]::Error.WriteLine("No Nagi window belongs to process $ProcessId.")
  exit 1
}

switch ($Do) {
  'info' { [NagiFrame]::Info($window) }
  'watch' { [NagiFrame]::Watch($window, [int]$a.ms) }
  'hit' { [NagiFrame]::Hit($window, [int[]]$a.points) }
  'place' { [NagiFrame]::Place($window, $a.x, $a.y, $a.width, $a.height, [bool]$a.top); '{}' }
  'sys' { [NagiFrame]::Sys($window, $a.command); '{}' }
  'post' { [NagiFrame]::Post($window, $a.x, $a.y, $a.message, $a.hit); '{}' }
  'mouse' { [NagiFrame]::Mouse($window, [int[]]$a.steps, $(if ($a.delay) { $a.delay } else { 60 }), [string]$a.shot) }
  'keys' { [NagiFrame]::Keys($window, [int[]]$a.keys) }
  'shot' { [NagiFrame]::Shot($window, $a.file, [int]$a.margin); '{}' }
  default { throw "Unknown action $Do" }
}
