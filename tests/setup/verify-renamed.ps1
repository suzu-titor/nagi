# Verifies that updating from "Nagi" (v0.10.x) to a Chromium build with a new visible display name
# (e.g. "Strata") leaves ONE program entry, renamed shortcuts with the same AppUserModelID,
# migrated browser registration preserving ProgID NagiHTML, and the same install folder & exe path.
param(
  [string]$DisplayName = 'Strata',
  [string]$ProductName = 'nagi',
  [string]$BundleId = 'app.nagi.desktop',
  [string]$ProgId = 'NagiHTML'
)
$ErrorActionPreference = 'Stop'

$instDir = Join-Path $env:LOCALAPPDATA $ProductName
$exe = Join-Path $instDir "$ProductName.exe"
if (-not (Test-Path $exe)) { throw "Executable missing: $exe" }
if (-not (Test-Path (Join-Path $instDir 'libcef.dll'))) { throw "libcef.dll missing in $instDir" }
if (Test-Path "$instDir.new") { throw "Staging folder $instDir.new was left behind." }
if (Test-Path "$instDir.old") { throw "Backup folder $instDir.old was left behind." }

# 1. Exactly ONE Add/Remove Programs entry, named $DisplayName.
$uninstRoot = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$ours = Get-ChildItem $uninstRoot -ErrorAction SilentlyContinue | Where-Object {
  $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
  $loc = ($p.InstallLocation -replace '"', '').TrimEnd('\')
  $loc -ieq $instDir -or $_.PSChildName -ieq $ProductName -or $_.PSChildName -ieq $DisplayName
}
if (@($ours).Count -ne 1) {
  throw "Expected exactly 1 Uninstall entry, found $(@($ours).Count): $($ours.PSChildName -join ', ')"
}
$entry = Get-ItemProperty $ours[0].PSPath
if ($entry.DisplayName -ne $DisplayName) {
  throw "Expected DisplayName '$DisplayName', got '$($entry.DisplayName)'"
}
if (($entry.InstallLocation -replace '"', '').TrimEnd('\') -ine $instDir) {
  throw "Wrong InstallLocation: $($entry.InstallLocation)"
}
Write-Host "OK  Uninstall entry: key=$($ours[0].PSChildName), DisplayName=$($entry.DisplayName)"

# 2. Shortcuts renamed to $DisplayName, legacy nagi.lnk gone, AppUserModelID preserved.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LnkProps {
  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  struct PROPERTYKEY { public Guid fmtid; public uint pid; }
  [StructLayout(LayoutKind.Explicit, Size = 24)]
  struct PROPVARIANT {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr ptr;
  }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    int GetCount(out uint cProps);
    int GetAt(uint iProp, out PROPERTYKEY pkey);
    int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHGetPropertyStoreFromParsingName(string path, IntPtr pbc, uint flags, ref Guid iid, out IPropertyStore store);
  [DllImport("ole32.dll")]
  static extern int PropVariantClear(ref PROPVARIANT pvar);

  public static string AppUserModelId(string lnkPath) {
    var iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
    IPropertyStore store;
    int hr = SHGetPropertyStoreFromParsingName(lnkPath, IntPtr.Zero, 0, ref iid, out store);
    if (hr != 0 || store == null) return "<hr=" + hr + ">";
    var key = new PROPERTYKEY { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
    PROPVARIANT pv;
    hr = store.GetValue(ref key, out pv);
    if (hr != 0) return "<get-hr=" + hr + ">";
    try {
      // Strictly require VT_LPWSTR (31), as Microsoft documents for System.AppUserModel.ID.
      if (pv.vt != 31 || pv.ptr == IntPtr.Zero) return "<vt=" + pv.vt + ">";
      return Marshal.PtrToStringUni(pv.ptr);
    } finally {
      PropVariantClear(ref pv);
    }
  }
}
'@

$shell = New-Object -ComObject WScript.Shell
$startMenu = [Environment]::GetFolderPath('Programs')
$desktop = [Environment]::GetFolderPath('Desktop')

foreach ($pair in @(
  @{ Name = 'Start Menu'; Dir = $startMenu; CheckAumid = $true },
  @{ Name = 'Desktop'; Dir = $desktop; CheckAumid = $true }
)) {
  $oldLnk = Join-Path $pair.Dir "$ProductName.lnk"
  $newLnk = Join-Path $pair.Dir "$DisplayName.lnk"
  if (Test-Path $oldLnk) { throw "$($pair.Name) still has legacy shortcut: $oldLnk" }
  if (-not (Test-Path $newLnk)) { throw "$($pair.Name) missing renamed shortcut: $newLnk" }
  $sc = $shell.CreateShortcut($newLnk)
  if ($sc.TargetPath -ine $exe) { throw "$($pair.Name) shortcut target '$($sc.TargetPath)' != '$exe'" }
  if ($pair.CheckAumid) {
    $aumid = [LnkProps]::AppUserModelId($newLnk)
    if ($aumid -ne $BundleId) { throw "$($pair.Name) shortcut AppUserModelID '$aumid' != '$BundleId'" }
    Write-Host "OK  $($pair.Name) shortcut: $newLnk -> $($sc.TargetPath) (AppUserModelID=$aumid, VT_LPWSTR)"
  } else {
    Write-Host "OK  $($pair.Name) shortcut: $newLnk -> $($sc.TargetPath)"
  }
}

# 3. Default-browser registration moved to $DisplayName, legacy Nagi entry removed, ProgID NagiHTML kept.
$regApps = Get-ItemProperty 'HKCU:\Software\RegisteredApplications' -ErrorAction SilentlyContinue
if ($null -ne $regApps.PSObject.Properties['Nagi']) {
  throw "Legacy RegisteredApplications\\Nagi still present alongside $DisplayName."
}
if (Test-Path 'HKCU:\Software\Clients\StartMenuInternet\Nagi') {
  throw "Legacy StartMenuInternet\\Nagi key still present."
}
$expectedCaps = "Software\Clients\StartMenuInternet\$DisplayName\Capabilities"
$actualCaps = $regApps.$DisplayName
if ($actualCaps -ine $expectedCaps) {
  throw "RegisteredApplications\\$DisplayName = '$actualCaps', expected '$expectedCaps'"
}
$urls = Get-ItemProperty "HKCU:\$expectedCaps\URLAssociations"
if ($urls.http -ne $ProgId -or $urls.https -ne $ProgId) {
  throw "URLAssociations must keep $ProgId (got http=$($urls.http), https=$($urls.https))"
}
$cmd = (Get-ItemProperty "HKCU:\Software\Classes\$ProgId\shell\open\command").'(default)'
$expectedCmd = "`"$exe`" `"%1`""
if ($cmd -ine $expectedCmd) {
  throw "Classes\\$ProgId command = '$cmd', expected '$expectedCmd'"
}
Write-Host "OK  Browser registration: $DisplayName -> $ProgId -> $cmd"
