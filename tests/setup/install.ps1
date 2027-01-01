# Installs with nagi-setup.exe the way a person does: opens it, presses its button, and waits
# until Nagi stands there and the installer is gone. Then it closes Nagi and leaves it installed.
# For Windows PowerShell 5.1:
#   powershell -File install.ps1 -Setup <nagi-setup.exe> [-Name nagi] [-Pictures <folder for pictures of the screen>]
# The button is found the way a screen reader finds it, so this fails if one could not.
param([Parameter(Mandatory)][string]$Setup, [string]$Name = 'nagi', [string]$Pictures,
  [string]$Button = 'Install Nagi')
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies Accessibility @'
using System; using System.Text; using System.Collections.Generic;
using System.Runtime.InteropServices; using Accessibility;
public static class Screen {
  delegate bool Each(IntPtr window, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr of, Each each, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr window, int id,
    ref Guid kind, [MarshalAs(UnmanagedType.Interface)] out IAccessible found);
  [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr window, int what);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int what, out int value, int size);
  public static List<IntPtr> Of(int process) {
    var all = new List<IntPtr>();
    EnumWindows((w, l) => {
      uint p; GetWindowThreadProcessId(w, out p);
      if (p == process && IsWindowVisible(w)) all.Add(w);
      return true;
    }, IntPtr.Zero);
    return all;
  }
  // Whether it has a window in the taskbar that is drawn on the screen, and not kept back.
  public static IntPtr MainWindow(int process) {
    foreach (var window in Of(process)) {
      int back;
      if ((GetWindowLongW(window, -20) & 0x40000) == 0) continue;
      if (DwmGetWindowAttribute(window, 14, out back, 4) == 0 && back == 0) return window;
    }
    return IntPtr.Zero;
  }
  // What a screen reader hears, one thing a line. Presses the button of that name.
  public static string Hear(int process, string press) {
    var heard = new StringBuilder();
    foreach (var window in Of(process)) EnumChildWindows(window, (w, l) => {
      var kind = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71"); IAccessible one;
      if (AccessibleObjectFromWindow(w, -4, ref kind, out one) != 0) return true;
      try {
        var button = 43.Equals(one.get_accRole(0));
        var name = one.get_accName(0);
        heard.AppendLine((button ? "[" : "") + name + (button ? "]" : ""));
        if (!button || press == null || name != press) return true;
        one.accDoDefaultAction(0);
        return false;
      } catch (ArgumentException) { return true; } // It went while it was being read.
        catch (COMException) { return true; }
    }, IntPtr.Zero);
    return heard.ToString().Trim();
  }
  public static void Close(int process) {
    // Winit's event receiver also has WS_VISIBLE. Closing it strands the request to exit.
    var window = MainWindow(process);
    if (window == IntPtr.Zero || !PostMessageW(window, 0x10, IntPtr.Zero, IntPtr.Zero))
      throw new InvalidOperationException("Could not ask Nagi to close.");
  }
}
'@
function Wait-Until([string]$What, [int]$Seconds, [scriptblock]$Met) {
  $until = (Get-Date).AddSeconds($Seconds)
  while (-not (& $Met)) {
    if ((Get-Date) -gt $until) { throw "Waited $Seconds seconds for this: $What" }
    Start-Sleep -Milliseconds 100
  }
}
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
if ($Pictures) { $Pictures = (New-Item -ItemType Directory -Force $Pictures).FullName }
function Save-Screen {
  if (-not $Pictures) { return }
  $all = [Windows.Forms.SystemInformation]::VirtualScreen
  $picture = New-Object Drawing.Bitmap $all.Width, $all.Height
  $ink = [Drawing.Graphics]::FromImage($picture)
  try {
    $ink.CopyFromScreen($all.Location, [Drawing.Point]::Empty, $all.Size)
    $picture.Save(("$Pictures\{0:d6}.jpg" -f $clock.ElapsedMilliseconds), [Drawing.Imaging.ImageFormat]::Jpeg)
  } catch { Write-Host "No picture: $_" }
  finally { $ink.Dispose(); $picture.Dispose() }
}
$clock = [Diagnostics.Stopwatch]::StartNew()
$program = "$env:LOCALAPPDATA\$Name\$Name.exe"
$installer = Start-Process $Setup -PassThru
Wait-Until 'the installer shows its button' 30 { [Screen]::Hear($installer.Id, $null) -match "\[$Button\]" }
"$($clock.ElapsedMilliseconds) ms  the button is there"
$null = [Screen]::Hear($installer.Id, $Button)
$script:said = ''
Wait-Until 'the installer is done' 120 {
  Save-Screen
  if (-not $installer.HasExited) {
    $now = ([Screen]::Hear($installer.Id, $null) -split "`r?`n")[0]
    # Nothing is heard from a window that is just closing.
    if ($now -and $now -ne $script:said) { $script:said = $now; Write-Host "$($clock.ElapsedMilliseconds) ms  $now" }
  }
  $installer.HasExited
}
$seen = @(Get-Process $Name -ErrorAction Ignore | Where-Object { [Screen]::MainWindow($_.Id) -ne [IntPtr]::Zero }).Count
Save-Screen
"$($clock.ElapsedMilliseconds) ms  the installer closed, code $($installer.ExitCode)"
if ($said -notmatch 'opening') { throw "It ended at: $said" }
if (-not $seen) { throw 'The installer went before Nagi could be seen.' }
if (-not (Test-Path $program)) { throw 'The program is not in its place.' }
$nagi = Get-Process $Name | Where-Object { $_.Path -eq $program -and [Screen]::MainWindow($_.Id) -ne [IntPtr]::Zero }
if (-not $nagi) { throw 'Nagi did not open.' }
if (Get-ChildItem $env:TEMP -Filter 'nagi-setup-*') { throw 'The installer left files behind.' }
[Screen]::Close($nagi.Id)
if (-not $nagi.WaitForExit(20000)) { throw 'Nagi did not close.' }
"$($clock.ElapsedMilliseconds) ms  Nagi opened by itself, and closed when asked"
