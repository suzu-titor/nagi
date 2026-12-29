# Waits for a Windows file dialog of one process and prints its title. With -File it
# writes that path into the dialog and confirms it; without, it cancels. Only windows
# of that process are touched. With -Below also those of the processes it started: WebView2
# shows the dialogs of a page from a process of its own.
param([Parameter(Mandatory)][int]$ProcessId, [string]$File, [switch]$Below)
. (Join-Path $PSScriptRoot 'compiled.ps1')
Add-Compiled @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class NagiDialog {
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each e, IntPtr p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessage")] static extern IntPtr ReadText(IntPtr h, uint m, IntPtr w, StringBuilder l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessage")] static extern IntPtr Send(IntPtr h, uint m, IntPtr w, IntPtr l);

  static string Kind(IntPtr h) { var s = new StringBuilder(64); GetClassName(h, s, 64); return s.ToString(); }

  public static IntPtr Find(int process) {
    var found = IntPtr.Zero;
    EnumWindows((h, p) => {
      uint id; GetWindowThreadProcessId(h, out id);
      if (id != process || !IsWindowVisible(h) || Kind(h) != "#32770") return true;
      found = h;
      return false;
    }, IntPtr.Zero);
    return found;
  }
  public static string Title(IntPtr h) { var s = new StringBuilder(128); GetWindowText(h, s, 128); return s.ToString(); }
  public static void Cancel(IntPtr dialog) { PostMessage(dialog, 0x0010, IntPtr.Zero, IntPtr.Zero); }

  // The address bar's box has the same shape as the one for the name, and some Windows
  // versions show it.
  static bool Address(IntPtr h) {
    for (; h != IntPtr.Zero; h = GetParent(h)) {
      var kind = Kind(h);
      if (kind == "Address Band Root" || kind == "Breadcrumb Parent") return true;
    }
    return false;
  }

  // The box for the file name is the edit field inside a combo box.
  static IntPtr Box(IntPtr dialog) {
    var box = IntPtr.Zero;
    EnumChildWindows(dialog, (h, p) => {
      if (Kind(h) != "Edit" || Kind(GetParent(h)) != "ComboBox" || !IsWindowVisible(h) || Address(h)) return true;
      box = h;
      return false;
    }, IntPtr.Zero);
    return box;
  }
  public static string Text(IntPtr dialog) {
    var now = new StringBuilder(1024);
    ReadText(Box(dialog), 0x000D, (IntPtr)1024, now);
    return now.ToString();
  }
  // Key by key, as a person does. Text that is only set can be ignored for the name the
  // dialog suggested.
  public static void Type(IntPtr dialog, string path) {
    var box = Box(dialog);
    if (box == IntPtr.Zero) return;
    Send(box, 0x00B1, IntPtr.Zero, (IntPtr)(-1));
    foreach (var letter in path) Send(box, 0x0102, (IntPtr)letter, (IntPtr)1);
  }
  // Every edit field of the dialog, to tell what went wrong on a computer nobody sees.
  public static string Fields(IntPtr dialog) {
    var all = new StringBuilder();
    EnumChildWindows(dialog, (h, p) => {
      if (Kind(h) != "Edit") return true;
      var text = new StringBuilder(1024); ReadText(h, 0x000D, (IntPtr)1024, text);
      var way = "";
      for (var up = h; up != IntPtr.Zero && up != dialog; up = GetParent(up)) way = Kind(up) + "#" + GetDlgCtrlID(up) + " " + way;
      all.AppendLine(way + (IsWindowVisible(h) ? "shown" : "hidden") + " \"" + text + "\"");
      return true;
    }, IntPtr.Zero);
    return all.ToString();
  }
  public static void Confirm(IntPtr dialog) { PostMessage(GetDlgItem(dialog, 1), 0x00F5, IntPtr.Zero, IntPtr.Zero); }
}
'@
$ids = @($ProcessId)
if ($Below) {
  $all = Get-CimInstance Win32_Process
  do {
    $count = $ids.Count
    $ids = @($ids + ($all | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object ProcessId) | Sort-Object -Unique)
  } while ($ids.Count -gt $count)
}
$dialog = [IntPtr]::Zero
for ($i = 0; $i -lt 150 -and $dialog -eq [IntPtr]::Zero; $i++) {
  Start-Sleep -Milliseconds 100
  foreach ($id in $ids) {
    $dialog = [NagiDialog]::Find($id)
    if ($dialog -ne [IntPtr]::Zero) { break }
  }
}
if ($dialog -eq [IntPtr]::Zero) { Write-Error 'No file dialog appeared.'; exit 1 }
$title = [NagiDialog]::Title($dialog)
if (-not $File) {
  [NagiDialog]::Cancel($dialog)
  Write-Output $title
  exit 0
}
# The dialog fills in its own name some time after it is shown, later on a slow machine.
# So the path is typed again until it has stayed for a second.
$stayed = 0
for ($i = 0; $i -lt 150 -and $stayed -lt 10; $i++) {
  Start-Sleep -Milliseconds 100
  if ([NagiDialog]::Text($dialog) -eq $File) { $stayed++; continue }
  $stayed = 0
  [NagiDialog]::Type($dialog, $File)
}
if ($env:NAGI_TEST_OUTPUT) {
  $fields = "$title`n" + [NagiDialog]::Fields($dialog)
  Add-Content -Encoding utf8 -Path (Join-Path $env:NAGI_TEST_OUTPUT 'dialogs.txt') -Value $fields
}
if ($stayed -lt 10) { Write-Error "The dialog '$title' did not keep the file name."; exit 1 }
[NagiDialog]::Confirm($dialog)
for ($i = 0; $i -lt 100; $i++) {
  Start-Sleep -Milliseconds 100
  if ([NagiDialog]::Find($ProcessId) -eq [IntPtr]::Zero) { Write-Output $title; exit 0 }
}
Write-Error "The dialog '$title' did not take the file."
exit 1
