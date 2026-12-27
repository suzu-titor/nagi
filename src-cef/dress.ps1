# Gives CEF's bootstrap program Nagi's icon, name and version, which nagi.dll carries already.
param([Parameter(Mandatory)][string]$From, [Parameter(Mandatory)][string]$To)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class Dress {
  delegate bool Each(IntPtr m, IntPtr type, IntPtr name, IntPtr extra);
  delegate bool EachLanguage(IntPtr m, IntPtr type, IntPtr name, ushort language, IntPtr extra);
  const string K = "kernel32.dll";
  [DllImport(K, CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr LoadLibraryExW(string file, IntPtr none, uint how);
  [DllImport(K)] static extern bool FreeLibrary(IntPtr m);
  [DllImport(K)] static extern bool EnumResourceNamesW(IntPtr m, IntPtr type, Each each, IntPtr extra);
  [DllImport(K)] static extern bool EnumResourceLanguagesW(IntPtr m, IntPtr type, IntPtr name, EachLanguage each, IntPtr extra);
  [DllImport(K, SetLastError = true)] static extern IntPtr FindResourceExW(IntPtr m, IntPtr type, IntPtr name, ushort language);
  [DllImport(K)] static extern uint SizeofResource(IntPtr m, IntPtr r);
  [DllImport(K)] static extern IntPtr LoadResource(IntPtr m, IntPtr r);
  [DllImport(K)] static extern IntPtr LockResource(IntPtr r);
  [DllImport(K, CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr BeginUpdateResourceW(string file, bool clear);
  [DllImport(K, SetLastError = true)] static extern bool UpdateResourceW(IntPtr u, IntPtr type, IntPtr name, ushort language, byte[] data, uint size);
  [DllImport(K, SetLastError = true)] static extern bool EndUpdateResourceW(IntPtr u, bool discard);
  class Part { public IntPtr Type, Name; public ushort Language; public byte[] Data; }

  // Icons, the lists of their sizes, and the version.
  static readonly int[] Types = { 3, 14, 16 };

  static List<Part> Parts(string file) {
    var all = new List<Part>();
    IntPtr m = LoadLibraryExW(file, IntPtr.Zero, 2);
    if (m == IntPtr.Zero) throw new Win32Exception();
    foreach (int type in Types) {
      EnumResourceNamesW(m, (IntPtr)type, (a, t, name, b) => {
        if ((ulong)name > 0xffff) throw new Exception("A resource with a name in letters: " + file);
        EnumResourceLanguagesW(m, t, name, (c, d, e, language, f) => {
          IntPtr r = FindResourceExW(m, t, name, language);
          var data = new byte[SizeofResource(m, r)];
          Marshal.Copy(LockResource(LoadResource(m, r)), data, 0, data.Length);
          all.Add(new Part { Type = t, Name = name, Language = language, Data = data });
          return true;
        }, IntPtr.Zero);
        return true;
      }, IntPtr.Zero);
    }
    FreeLibrary(m);
    return all;
  }

  public static int Copy(string from, string to) {
    List<Part> wanted = Parts(from), old = Parts(to);
    if (wanted.Count < 3) throw new Exception("No icon or version in " + from);
    IntPtr u = BeginUpdateResourceW(to, false);
    if (u == IntPtr.Zero) throw new Win32Exception();
    foreach (Part p in old)
      if (!UpdateResourceW(u, p.Type, p.Name, p.Language, null, 0)) throw new Win32Exception();
    foreach (Part p in wanted)
      if (!UpdateResourceW(u, p.Type, p.Name, p.Language, p.Data, (uint)p.Data.Length)) throw new Win32Exception();
    if (!EndUpdateResourceW(u, false)) throw new Win32Exception();
    return wanted.Count;
  }
}
'@
$count = [Dress]::Copy((Resolve-Path $From).Path, (Resolve-Path $To).Path)
Write-Output "$count icons and names copied"
