# Every process below one, with what Windows says of its rights. The answer is Windows' own, not
# what the browser claims in a switch. Prints JSON.
param([Parameter(Mandatory)][int]$ProcessId)
. (Join-Path $PSScriptRoot 'compiled.ps1')
Add-Compiled @'
using System;
using System.Runtime.InteropServices;
public static class NagiRights {
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr t, int kind, IntPtr data, int size, out int needed);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint at);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);

  // -1 when Windows does not say.
  static int Ask(IntPtr token, int kind, Func<IntPtr, int> read) {
    int size; GetTokenInformation(token, kind, IntPtr.Zero, 0, out size);
    if (size <= 0) return -1;
    var data = Marshal.AllocHGlobal(size);
    try { return GetTokenInformation(token, kind, data, size, out size) ? read(data) : -1; }
    finally { Marshal.FreeHGlobal(data); }
  }
  static int Level(IntPtr label) {
    var sid = Marshal.ReadIntPtr(label);
    return Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(Marshal.ReadByte(GetSidSubAuthorityCount(sid)) - 1)));
  }
  // The level of trust, how many restricting groups, and whether it is in an app container.
  public static int[] Of(int id) {
    var process = OpenProcess(0x1000, false, id);
    if (process == IntPtr.Zero) return null;
    IntPtr token;
    try {
      if (!OpenProcessToken(process, 8, out token)) return new[] { -1, -1, -1 };
      try {
        return new[] { Ask(token, 25, Level), Ask(token, 11, p => Marshal.ReadInt32(p)), Ask(token, 29, p => Marshal.ReadInt32(p)) };
      } finally { CloseHandle(token); }
    } finally { CloseHandle(process); }
  }
}
'@
$all = Get-CimInstance Win32_Process
$ids = @($ProcessId)
do {
  $count = $ids.Count
  $ids = @($ids + ($all | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object ProcessId) | Sort-Object -Unique)
} while ($ids.Count -gt $count)
$found = foreach ($process in $all | Where-Object { $ids -contains $_.ProcessId }) {
  $line = [string]$process.CommandLine
  $read = { param($name) if ($line -match "--$name=([^\s`"]+)") { $Matches[1] } else { '' } }
  $rights = [NagiRights]::Of($process.ProcessId)
  if ($null -eq $rights) { continue }
  [ordered]@{
    id = $process.ProcessId
    name = $process.Name
    type = & $read 'type'
    part = & $read 'utility-sub-type'
    sandbox = & $read 'service-sandbox-type'
    open = $line -match '--no-sandbox'
    level = $rights[0]
    restricted = $rights[1]
    container = $rights[2]
  }
}
ConvertTo-Json -Compress @($found)
