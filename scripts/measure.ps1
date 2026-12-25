<#
.SYNOPSIS
Reproducible startup, idle CPU, and process-tree memory measurement for Nagi.

.DESCRIPTION
Runs a Nagi executable against a disposable data directory (NAGI_DATA_DIR) with
synthetic local pages served from loopback, measures:
  - Cold start (fresh NAGI_DATA_DIR; NOT a cold OS disk cache) and warm start
  - Idle CPU across the whole process tree
  - Process-tree Private Working Set and Private Bytes (including every
    msedgewebview2 descendant) for 1 tab, 10 tabs, and 10 tabs once the idle
    ones are asleep or released
  - Non-personal machine details (CPU, RAM, Windows build, WebView2 version,
    display scaling)

Writes a readable summary table to stdout and JSON either to -OutJson or to
stdout. Stops only processes it started (by PID) and deletes only the temporary
directory it created.

.EXAMPLE
powershell -ExecutionPolicy Bypass -File scripts/measure.ps1 src-tauri/target/release/nagi.exe

.EXAMPLE
powershell -ExecutionPolicy Bypass -File scripts/measure.ps1 src-tauri/target/release/nagi.exe -OutJson perf.json -Long
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$ExePath,

    [Parameter(Mandatory = $false)]
    [string]$OutJson,

    [int]$ColdRuns = 3,
    [int]$WarmRuns = 3,
    [int]$IdleSeconds = 5,
    [int]$SuspendAfterSeconds = 16,
    [int]$SuspendWaitSeconds = 0,
    [int]$ReadyTimeoutSeconds = 30,
    [int]$SettleSeconds = 2,
    [switch]$UseMinuteSetting,
    [switch]$Long,
    [switch]$JsonOnly,
    [string]$BuildLabel
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($Long) {
    if (-not $PSBoundParameters.ContainsKey('ColdRuns')) { $ColdRuns = 5 }
    if (-not $PSBoundParameters.ContainsKey('WarmRuns')) { $WarmRuns = 5 }
    if (-not $PSBoundParameters.ContainsKey('IdleSeconds')) { $IdleSeconds = 15 }
    if (-not $PSBoundParameters.ContainsKey('SettleSeconds')) { $SettleSeconds = 3 }
    if (-not $PSBoundParameters.ContainsKey('SuspendAfterSeconds')) {
        $SuspendAfterSeconds = $SettleSeconds + $IdleSeconds + 10
    }
    if (-not $PSBoundParameters.ContainsKey('SuspendWaitSeconds') -and $UseMinuteSetting) {
        $SuspendWaitSeconds = 138
    }
}

# Long enough to pass twice the threshold, when idle pages are released.
if ($SuspendWaitSeconds -le 0) {
    if ($UseMinuteSetting) {
        $SuspendWaitSeconds = 138
    } else {
        $SuspendWaitSeconds = 2 * $SuspendAfterSeconds + 8
    }
}

$resolvedExe = (Resolve-Path -LiteralPath $ExePath).Path
if (-not (Test-Path -LiteralPath $resolvedExe -PathType Leaf)) {
    throw "Executable not found."
}

if (-not $BuildLabel) {
    if ($resolvedExe -match '[\\/]debug[\\/]') {
        $BuildLabel = 'debug'
    } elseif ($resolvedExe -match '[\\/]release[\\/]') {
        $BuildLabel = 'release'
    } else {
        $BuildLabel = 'unknown'
    }
}

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

if (-not ('NagiBenchNative' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class NagiBenchNative {
    // --- SQLite via Windows built-in winsqlite3.dll ---
    private const int SQLITE_OK = 0;
    private const int SQLITE_OPEN_READWRITE = 0x00000002;
    private const int SQLITE_OPEN_CREATE = 0x00000004;

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_open_v2(byte[] filename, out IntPtr db, int flags, IntPtr zVfs);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_exec(IntPtr db, byte[] sql, IntPtr callback, IntPtr arg, out IntPtr errmsg);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_close(IntPtr db);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern void sqlite3_free(IntPtr ptr);

    private static byte[] ToUtf8Z(string s) {
        var bytes = Encoding.UTF8.GetBytes(s);
        var buf = new byte[bytes.Length + 1];
        Buffer.BlockCopy(bytes, 0, buf, 0, bytes.Length);
        return buf;
    }

    public static void SqliteExec(string dbPath, string sql) {
        IntPtr db = IntPtr.Zero;
        int rc = sqlite3_open_v2(ToUtf8Z(dbPath), out db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, IntPtr.Zero);
        if (rc != SQLITE_OK) {
            if (db != IntPtr.Zero) sqlite3_close(db);
            throw new InvalidOperationException("sqlite3_open_v2 failed with code " + rc);
        }
        try {
            IntPtr errmsg = IntPtr.Zero;
            rc = sqlite3_exec(db, ToUtf8Z(sql), IntPtr.Zero, IntPtr.Zero, out errmsg);
            if (rc != SQLITE_OK) {
                string msg = errmsg != IntPtr.Zero ? Marshal.PtrToStringAnsi(errmsg) : ("code " + rc);
                if (errmsg != IntPtr.Zero) sqlite3_free(errmsg);
                throw new InvalidOperationException("sqlite3_exec failed: " + msg);
            }
        } finally {
            sqlite3_close(db);
        }
    }

    // --- Process tree, memory (EX2), CPU times, DPI ---
    private const uint TH32CS_SNAPPROCESS = 0x00000002;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint PROCESS_VM_READ = 0x0010;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct PROCESSENTRY32W {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_MEMORY_COUNTERS_EX2 {
        public uint cb;
        public uint PageFaultCount;
        public UIntPtr PeakWorkingSetSize;
        public UIntPtr WorkingSetSize;
        public UIntPtr QuotaPeakPagedPoolUsage;
        public UIntPtr QuotaPagedPoolUsage;
        public UIntPtr QuotaPeakNonPagedPoolUsage;
        public UIntPtr QuotaNonPagedPoolUsage;
        public UIntPtr PagefileUsage;
        public UIntPtr PeakPagefileUsage;
        public UIntPtr PrivateUsage;
        public UIntPtr PrivateWorkingSetSize;
        public ulong SharedCommitUsage;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FILETIME {
        public uint dwLowDateTime;
        public uint dwHighDateTime;
        public ulong ToUInt64() { return ((ulong)dwHighDateTime << 32) | dwLowDateTime; }
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool Process32FirstW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool Process32NextW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool K32GetProcessMemoryInfo(IntPtr hProcess, out PROCESS_MEMORY_COUNTERS_EX2 ppsmemCounters, uint cb);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessTimes(IntPtr hProcess, out FILETIME creation, out FILETIME exit, out FILETIME kernel, out FILETIME user);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    private static extern uint GetDpiForSystem();

    public static uint GetSystemDpi() {
        SetProcessDpiAwarenessContext(new IntPtr(-4)); // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
        return GetDpiForSystem();
    }

    public sealed class ProcSample {
        public int Pid;
        public string Name;
        public long PrivateWorkingSetBytes;
        public long PrivateBytes;
        public long WorkingSetBytes;
        public ulong CpuTicks100Ns;
    }

    public static List<ProcSample> SnapshotTree(int rootPid) {
        var children = new Dictionary<uint, List<PROCESSENTRY32W>>();
        var byPid = new Dictionary<uint, PROCESSENTRY32W>();
        IntPtr snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snap == IntPtr.Zero || snap == new IntPtr(-1)) {
            throw new InvalidOperationException("CreateToolhelp32Snapshot failed");
        }
        try {
            var entry = new PROCESSENTRY32W();
            entry.dwSize = (uint)Marshal.SizeOf(entry);
            if (Process32FirstW(snap, ref entry)) {
                do {
                    byPid[entry.th32ProcessID] = entry;
                    List<PROCESSENTRY32W> list;
                    if (!children.TryGetValue(entry.th32ParentProcessID, out list)) {
                        list = new List<PROCESSENTRY32W>();
                        children[entry.th32ParentProcessID] = list;
                    }
                    list.Add(entry);
                } while (Process32NextW(snap, ref entry));
            }
        } finally {
            CloseHandle(snap);
        }

        var result = new List<ProcSample>();
        var queue = new Queue<uint>();
        var seen = new HashSet<uint>();
        uint root = (uint)rootPid;
        if (!byPid.ContainsKey(root)) {
            return result;
        }
        queue.Enqueue(root);
        seen.Add(root);

        while (queue.Count > 0) {
            uint pid = queue.Dequeue();
            PROCESSENTRY32W info;
            if (byPid.TryGetValue(pid, out info)) {
                var sample = ReadProcess(pid, info.szExeFile);
                if (sample != null) {
                    result.Add(sample);
                }
            }
            List<PROCESSENTRY32W> kids;
            if (children.TryGetValue(pid, out kids)) {
                foreach (var k in kids) {
                    if (seen.Add(k.th32ProcessID)) {
                        queue.Enqueue(k.th32ProcessID);
                    }
                }
            }
        }
        return result;
    }

    private static ProcSample ReadProcess(uint pid, string name) {
        IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, false, pid);
        if (h == IntPtr.Zero) {
            h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        }
        if (h == IntPtr.Zero) {
            return null;
        }
        try {
            var mem = new PROCESS_MEMORY_COUNTERS_EX2();
            mem.cb = (uint)Marshal.SizeOf(mem);
            if (!K32GetProcessMemoryInfo(h, out mem, mem.cb)) {
                return null;
            }
            FILETIME c, e, k, u;
            ulong cpu = 0;
            if (GetProcessTimes(h, out c, out e, out k, out u)) {
                cpu = k.ToUInt64() + u.ToUInt64();
            }
            return new ProcSample {
                Pid = (int)pid,
                Name = name ?? "",
                PrivateWorkingSetBytes = (long)mem.PrivateWorkingSetSize.ToUInt64(),
                PrivateBytes = (long)mem.PrivateUsage.ToUInt64(),
                WorkingSetBytes = (long)mem.WorkingSetSize.ToUInt64(),
                CpuTicks100Ns = cpu
            };
        } finally {
            CloseHandle(h);
        }
    }
}

public sealed class NagiBenchServer : IDisposable {
    private readonly TcpListener _listener;
    private readonly Thread _thread;
    private volatile bool _stop;
    private readonly ConcurrentDictionary<string, int> _hits = new ConcurrentDictionary<string, int>(StringComparer.Ordinal);
    private readonly Dictionary<string, byte[]> _pages = new Dictionary<string, byte[]>(StringComparer.Ordinal);

    public int Port { get; private set; }
    public int PageBytes { get; private set; }

    public NagiBenchServer(int pageCount) {
        for (int i = 1; i <= pageCount; i++) {
            string path = "/page/" + i;
            byte[] body = Encoding.UTF8.GetBytes(BuildPageHtml(i));
            _pages[path] = body;
            PageBytes = body.Length;
        }
        _listener = new TcpListener(IPAddress.Loopback, 0);
        _listener.Start();
        Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        _thread = new Thread(ServeLoop);
        _thread.IsBackground = true;
        _thread.Start();
    }

    private static string BuildPageHtml(int index) {
        var sb = new StringBuilder(22000);
        sb.Append("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">");
        sb.Append("<title>Page ").Append(index).Append("</title>");
        sb.Append("<style>");
        sb.Append("body{font:15px/1.6 system-ui,sans-serif;margin:0;padding:24px;background:#f7f7f4;color:#1d2420}");
        sb.Append("main{max-width:860px;margin:0 auto}header{border-bottom:1px solid #d7dcd8;margin-bottom:20px;padding-bottom:12px}");
        sb.Append(".grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}");
        sb.Append("article{background:#fff;border:1px solid #e1e5e2;border-radius:8px;padding:14px}");
        sb.Append("h2{font-size:16px;margin:0 0 8px}p{margin:0 0 8px;color:#39433e}");
        sb.Append("</style></head><body><main><header><h1>Synthetic Benchmark Page ");
        sb.Append(index).Append("</h1><p>Deterministic static content for Nagi measurement.</p></header><div class=\"grid\">");
        for (int s = 1; s <= 48; s++) {
            sb.Append("<article><h2>Section ").Append(index).Append('.').Append(s).Append("</h2>");
            sb.Append("<p>Document ").Append(index).Append(" block ").Append(s);
            sb.Append(": local synthetic article body with steady layout, static styling, and no background timers or media streams so idle suspension stays eligible.</p>");
            sb.Append("<p>Reference token p").Append(index).Append("-s").Append(s).Append(" metric sample paragraph with realistic text density for layout and paint memory.</p></article>");
        }
        sb.Append("</div></main></body></html>");
        return sb.ToString();
    }

    public int HitCount(string path) {
        int count;
        return _hits.TryGetValue(path, out count) ? count : 0;
    }

    private void ServeLoop() {
        while (!_stop) {
            TcpClient client = null;
            try {
                client = _listener.AcceptTcpClient();
            } catch {
                break;
            }
            var c = client;
            ThreadPool.QueueUserWorkItem(_ => Handle(c));
        }
    }

    private void Handle(TcpClient client) {
        using (client) {
            try {
                client.ReceiveTimeout = 3000;
                client.SendTimeout = 5000;
                using (var stream = client.GetStream()) {
                    var reader = new StreamReader(stream, Encoding.ASCII, false, 4096, true);
                    string requestLine = reader.ReadLine();
                    if (string.IsNullOrEmpty(requestLine)) return;
                    string line;
                    while (!string.IsNullOrEmpty(line = reader.ReadLine())) { }
                    string[] parts = requestLine.Split(' ');
                    string method = parts.Length > 0 ? parts[0] : "GET";
                    string rawPath = parts.Length > 1 ? parts[1] : "/";
                    int q = rawPath.IndexOf('?');
                    string path = q >= 0 ? rawPath.Substring(0, q) : rawPath;

                    byte[] body;
                    string header;
                    if (path == "/favicon.ico") {
                        header = "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n";
                        body = new byte[0];
                    } else if (_pages.TryGetValue(path, out body)) {
                        _hits.AddOrUpdate(path, 1, (_, v) => v + 1);
                        header = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: "
                            + body.Length + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
                    } else {
                        body = Encoding.ASCII.GetBytes("Not Found");
                        header = "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nContent-Length: "
                            + body.Length + "\r\nConnection: close\r\n\r\n";
                    }
                    byte[] hBytes = Encoding.ASCII.GetBytes(header);
                    stream.Write(hBytes, 0, hBytes.Length);
                    if (method != "HEAD" && body.Length > 0) {
                        stream.Write(body, 0, body.Length);
                    }
                    stream.Flush();
                }
            } catch {
                // Ignore closed client sockets
            }
        }
    }

    public void Dispose() {
        _stop = true;
        try { _listener.Stop(); } catch { }
    }
}
'@
}

function Get-Stats([double[]]$Values) {
    $sorted = @($Values | Sort-Object)
    $n = $sorted.Count
    if ($n -eq 0) { return $null }
    if ($n % 2 -eq 1) {
        $median = $sorted[[int][math]::Floor($n / 2)]
    } else {
        $median = ($sorted[($n / 2) - 1] + $sorted[$n / 2]) / 2.0
    }
    return [ordered]@{
        runs     = $n
        medianMs = [math]::Round($median, 1)
        minMs    = [math]::Round($sorted[0], 1)
        maxMs    = [math]::Round($sorted[$n - 1], 1)
        samplesMs = @($Values | ForEach-Object { [math]::Round($_, 1) })
    }
}

function Get-MachineDetails {
    $cpu = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1
    $cs = Get-CimInstance -ClassName Win32_ComputerSystem | Select-Object -First 1
    $cv = Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $wv2 = @(
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
        'HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
        'HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    ) | ForEach-Object {
        if (Test-Path -LiteralPath $_) {
            Get-ItemPropertyValue -Path $_ -Name pv -ErrorAction SilentlyContinue
        }
    } | Where-Object { $_ } | Select-Object -First 1

    $dpi = [int][NagiBenchNative]::GetSystemDpi()
    $scale = [int][math]::Round(($dpi * 100.0) / 96.0)
    $buildStr = "$($cv.CurrentBuildNumber).$($cv.UBR)"
    $dispVer = if ($cv.PSObject.Properties['DisplayVersion']) { [string]$cv.DisplayVersion } else { '' }
    $winName = if ([int]$cv.CurrentBuildNumber -ge 22000) { 'Windows 11' } else { 'Windows 10' }

    return [ordered]@{
        cpu                   = ($cpu.Name -replace '\s+', ' ').Trim()
        physicalCores         = [int]$cpu.NumberOfCores
        logicalProcessors     = [int]$cpu.NumberOfLogicalProcessors
        ramGb                 = [math]::Round(($cs.TotalPhysicalMemory / 1GB), 1)
        windows               = "$winName $dispVer (Build $buildStr)".Trim()
        windowsBuild          = $buildStr
        webview2Version       = if ($wv2) { [string]$wv2 } else { 'unknown' }
        displayScalingPercent = $scale
        displayDpi            = $dpi
    }
}

function Measure-TreeMemory([int]$RootPid) {
    $procs = [NagiBenchNative]::SnapshotTree($RootPid)
    $pws = [long]0
    $priv = [long]0
    $wv2Count = 0
    $wv2Pws = [long]0
    $wv2Priv = [long]0
    foreach ($p in $procs) {
        $pws += $p.PrivateWorkingSetBytes
        $priv += $p.PrivateBytes
        if ($p.Name -ieq 'msedgewebview2.exe') {
            $wv2Count++
            $wv2Pws += $p.PrivateWorkingSetBytes
            $wv2Priv += $p.PrivateBytes
        }
    }
    return [ordered]@{
        processCount                 = $procs.Count
        webview2ProcessCount         = $wv2Count
        privateWorkingSetMb          = [math]::Round($pws / 1MB, 2)
        privateBytesMb               = [math]::Round($priv / 1MB, 2)
        webview2PrivateWorkingSetMb  = [math]::Round($wv2Pws / 1MB, 2)
        webview2PrivateBytesMb       = [math]::Round($wv2Priv / 1MB, 2)
    }
}

function Measure-TreeIdleCpu([int]$RootPid, [int]$Seconds, [int]$LogicalProcessors) {
    $t0 = [NagiBenchNative]::SnapshotTree($RootPid)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    Start-Sleep -Seconds $Seconds
    $t1 = [NagiBenchNative]::SnapshotTree($RootPid)
    $sw.Stop()

    $before = @{}
    foreach ($p in $t0) { $before[$p.Pid] = $p.CpuTicks100Ns }

    [double]$deltaTicks = 0
    foreach ($p in $t1) {
        if ($before.ContainsKey($p.Pid)) {
            if ($p.CpuTicks100Ns -ge $before[$p.Pid]) {
                $deltaTicks += ($p.CpuTicks100Ns - $before[$p.Pid])
            }
        } else {
            $deltaTicks += $p.CpuTicks100Ns
        }
    }
    $cpuMs = $deltaTicks / 10000.0
    $wallMs = [double]$sw.Elapsed.TotalMilliseconds
    $oneCorePct = if ($wallMs -gt 0) { ($cpuMs / $wallMs) * 100.0 } else { 0.0 }
    $sysPct = if ($LogicalProcessors -gt 0) { $oneCorePct / $LogicalProcessors } else { $oneCorePct }

    return [ordered]@{
        windowSeconds  = [math]::Round($wallMs / 1000.0, 2)
        cpuMs          = [math]::Round($cpuMs, 1)
        oneCorePercent = [math]::Round($oneCorePct, 2)
        systemPercent  = [math]::Round($sysPct, 2)
        processCount   = $t1.Count
    }
}

$script:TrackedRootPids = New-Object System.Collections.Generic.List[int]

function Start-NagiInstance {
    param(
        [string]$DataDir,
        [string]$ReadyFile,
        [hashtable]$ExtraEnv
    )
    if (Test-Path -LiteralPath $ReadyFile) {
        Remove-Item -LiteralPath $ReadyFile -Force
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $resolvedExe
    $psi.UseShellExecute = $false
    $psi.WorkingDirectory = Split-Path -Parent $resolvedExe
    $psi.EnvironmentVariables['NAGI_DATA_DIR'] = $DataDir
    $psi.EnvironmentVariables['NAGI_READY_FILE'] = $ReadyFile
    if ($ExtraEnv) {
        foreach ($k in $ExtraEnv.Keys) {
            if ($null -eq $ExtraEnv[$k]) {
                $psi.EnvironmentVariables.Remove($k)
            } else {
                $psi.EnvironmentVariables[$k] = [string]$ExtraEnv[$k]
            }
        }
    } else {
        $psi.EnvironmentVariables.Remove('NAGI_SUSPEND_AFTER_SECONDS')
    }
    $proc = [System.Diagnostics.Process]::Start($psi)
    $script:TrackedRootPids.Add($proc.Id)
    return $proc
}

function Wait-NagiReady {
    param(
        [System.Diagnostics.Process]$Process,
        [string]$ReadyFile,
        [int]$TimeoutSec
    )
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSec)
    while ([DateTime]::UtcNow -lt $deadline) {
        if ($Process.HasExited) {
            throw "Nagi exited before becoming ready (exit code $($Process.ExitCode))."
        }
        if (Test-Path -LiteralPath $ReadyFile) {
            $raw = (Get-Content -LiteralPath $ReadyFile -Raw -ErrorAction SilentlyContinue)
            if ($raw -and $raw.Trim() -match '^\d+$') {
                return [double]$raw.Trim()
            }
        }
        Start-Sleep -Milliseconds 40
    }
    throw "Timed out after ${TimeoutSec}s waiting for NAGI_READY_FILE."
}

function Stop-NagiTree {
    param([System.Diagnostics.Process]$Process)
    if ($null -eq $Process) { return }
    $rootId = $Process.Id
    $treeBefore = @()
    try {
        if (-not $Process.HasExited) {
            $treeBefore = @([NagiBenchNative]::SnapshotTree($rootId) | ForEach-Object { $_.Pid })
            $null = $Process.CloseMainWindow()
            $null = $Process.WaitForExit(6000)
        }
    } catch { }

    # Stop only the PID we started and any remaining descendants of that PID.
    $remaining = New-Object System.Collections.Generic.HashSet[int]
    try {
        foreach ($p in [NagiBenchNative]::SnapshotTree($rootId)) {
            $null = $remaining.Add($p.Pid)
        }
    } catch { }
    foreach ($procId in $treeBefore) {
        $null = $remaining.Add($procId)
    }
    if (-not $Process.HasExited) {
        $null = $remaining.Add($rootId)
    }

    foreach ($procId in $remaining) {
        try {
            $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
            if ($p -and -not $p.HasExited) {
                Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
            }
        } catch { }
    }

    # Wait briefly for file handles in the disposable folder to close.
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    while ([DateTime]::UtcNow -lt $deadline) {
        $alive = $false
        foreach ($procId in $remaining) {
            if (Get-Process -Id $procId -ErrorAction SilentlyContinue) {
                $alive = $true
                break
            }
        }
        if (-not $alive) { break }
        Start-Sleep -Milliseconds 100
    }
    $null = $script:TrackedRootPids.Remove($rootId)
}

function Wait-MainWindowHandle {
    param([System.Diagnostics.Process]$Process, [int]$TimeoutSec = 15)
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSec)
    while ([DateTime]::UtcNow -lt $deadline) {
        if ($Process.HasExited) { throw "Nagi exited unexpectedly." }
        $Process.Refresh()
        if ($Process.MainWindowHandle -ne [IntPtr]::Zero) {
            return $Process.MainWindowHandle
        }
        Start-Sleep -Milliseconds 100
    }
    throw "Timed out waiting for Nagi main window handle."
}

function Invoke-UiaButton {
    param(
        [IntPtr]$WindowHandle,
        [string]$ButtonName,
        [int]$TimeoutMs = 15000
    )
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($WindowHandle)
    $cond = New-Object System.Windows.Automation.AndCondition(
        (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Button
        )),
        (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::NameProperty,
            $ButtonName
        ))
    )
    $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
    while ([DateTime]::UtcNow -lt $deadline) {
        try {
            $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
            if ($null -ne $el) {
                $pattern = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
                $pattern.Invoke()
                return $true
            }
        } catch {
            # WebView2 UIA tree may still be initializing
        }
        Start-Sleep -Milliseconds 150
    }
    throw "Could not find UI button '$ButtonName' within ${TimeoutMs}ms."
}

function Wait-ServerHit {
    param(
        [NagiBenchServer]$Server,
        [string]$Path,
        [int]$TimeoutSec = 15
    )
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSec)
    while ([DateTime]::UtcNow -lt $deadline) {
        if ($Server.HitCount($Path) -gt 0) { return $true }
        Start-Sleep -Milliseconds 80
    }
    throw "Timed out waiting for Nagi to load $Path from loopback server."
}

# While another window is in front, a press through UI Automation can focus the
# button and still never reach the page, so it is repeated until the page loads.
function Open-Page {
    param([IntPtr]$WindowHandle, [string]$ButtonName, [NagiBenchServer]$Server, [string]$Path)
    for ($try = 1; $try -le 6; $try++) {
        if ($Server.HitCount($Path) -gt 0) { return }
        try {
            $null = Invoke-UiaButton -WindowHandle $WindowHandle -ButtonName $ButtonName
            $null = Wait-ServerHit -Server $Server -Path $Path -TimeoutSec 3
            return
        } catch {
            if ($try -eq 6) { throw }
        }
    }
}

function Seed-Database {
    param(
        [string]$DbPath,
        [int]$Port,
        [int]$TabCount
    )
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $sessionJson = (@{
        version = 1
        layout = 'browse'
        activeTabId = 'bench-tab-1'
        splitTabId = $null
        openNoteId = $null
        activeFile = $null
        previewUrl = $null
        openFiles = @()
        composer = @{ text = ''; attachments = @() }
        drafts = @{}
        buildView = @{ main = 'browser'; side = $null }
        panels = @{
            browse = @{ rail = 220; railOpen = $true; right = 380; rightPanel = $null; bottom = 240; bottomOpen = $false; split = 0.5 }
            research = @{ rail = 220; railOpen = $true; right = 400; rightPanel = 'notebook'; bottom = 240; bottomOpen = $false; split = 0.5 }
            build = @{ rail = 240; railOpen = $true; right = 420; rightPanel = 'agent'; bottom = 260; bottomOpen = $true; split = 0.55 }
        }
    } | ConvertTo-Json -Depth 6 -Compress) -replace "'", "''"

    $settingsJson = (@{
        theme = 'system'
        greeting = 'sky'
        reduceTransparency = $false
        showClock = $true
        searchUrl = 'https://duckduckgo.com/?q=%s'
        shortcuts = @()
        pinnedSites = @()
        suspendAfterMinutes = 1
    } | ConvertTo-Json -Depth 4 -Compress) -replace "'", "''"

    $sb = New-Object System.Text.StringBuilder
    $null = $sb.AppendLine('BEGIN IMMEDIATE;')
    $null = $sb.AppendLine('DELETE FROM tabs; DELETE FROM sessions; DELETE FROM workspaces;')
    $null = $sb.AppendLine("INSERT INTO workspaces (id, name, path, trusted, created_at, last_opened_at) VALUES ('bench-ws', 'Bench', NULL, 0, $now, $now);")
    $null = $sb.AppendLine("INSERT INTO sessions (workspace_id, state, updated_at) VALUES ('bench-ws', '$sessionJson', $now);")
    $null = $sb.AppendLine("INSERT OR REPLACE INTO settings (key, value) VALUES ('preferences', '$settingsJson');")
    for ($i = 1; $i -le $TabCount; $i++) {
        $pos = $i - 1
        $url = "http://127.0.0.1:$Port/page/$i"
        $title = "Page $i"
        $null = $sb.AppendLine("INSERT INTO tabs (id, workspace_id, url, title, position, pinned, scroll_y, last_active_at, closed_at, preview) VALUES ('bench-tab-$i', 'bench-ws', '$url', '$title', $pos, 0, 0.0, $now, NULL, 0);")
    }
    $null = $sb.AppendLine('COMMIT;')
    [NagiBenchNative]::SqliteExec($DbPath, $sb.ToString())
}

$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("nagi-measure-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null

$server = $null
$activeProc = $null
$totalSw = [System.Diagnostics.Stopwatch]::StartNew()

try {
    $machine = Get-MachineDetails
    $server = New-Object NagiBenchServer 10

    # 1. Cold start: each run uses a brand-new NAGI_DATA_DIR (fresh DB + fresh WebView2 profile).
    #    Note: the OS disk cache is warm for the binary and WebView2 runtime DLLs.
    $coldSamples = New-Object System.Collections.Generic.List[double]
    $lastFreshDir = $null
    for ($i = 1; $i -le $ColdRuns; $i++) {
        $dataDir = Join-Path $tempRoot "cold-$i"
        New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
        $readyFile = Join-Path $tempRoot "ready-cold-$i.txt"
        $activeProc = Start-NagiInstance -DataDir $dataDir -ReadyFile $readyFile
        $ms = Wait-NagiReady -Process $activeProc -ReadyFile $readyFile -TimeoutSec $ReadyTimeoutSeconds
        $coldSamples.Add($ms)
        Stop-NagiTree -Process $activeProc
        $activeProc = $null
        $lastFreshDir = $dataDir
    }

    # 2. Warm start: reuse an already-initialized NAGI_DATA_DIR across runs.
    $warmDir = $lastFreshDir
    $warmSamples = New-Object System.Collections.Generic.List[double]
    for ($i = 1; $i -le $WarmRuns; $i++) {
        $readyFile = Join-Path $tempRoot "ready-warm-$i.txt"
        $activeProc = Start-NagiInstance -DataDir $warmDir -ReadyFile $readyFile
        $ms = Wait-NagiReady -Process $activeProc -ReadyFile $readyFile -TimeoutSec $ReadyTimeoutSeconds
        $warmSamples.Add($ms)
        Stop-NagiTree -Process $activeProc
        $activeProc = $null
    }

    # 3. Seeded workspace with 10 synthetic local tabs: measure 1 tab, 10 tabs, idle CPU, and 10 tabs after idle suspension.
    $seededDir = Join-Path $tempRoot 'seeded'
    Copy-Item -LiteralPath $warmDir -Destination $seededDir -Recurse -Force
    $dbPath = Join-Path $seededDir 'nagi.db'
    Seed-Database -DbPath $dbPath -Port $server.Port -TabCount 10

    $extraEnv = @{}
    if (-not $UseMinuteSetting) {
        $extraEnv['NAGI_SUSPEND_AFTER_SECONDS'] = "$SuspendAfterSeconds"
    }
    $readyFile = Join-Path $tempRoot 'ready-seeded.txt'
    $activeProc = Start-NagiInstance -DataDir $seededDir -ReadyFile $readyFile -ExtraEnv $extraEnv
    $null = Wait-NagiReady -Process $activeProc -ReadyFile $readyFile -TimeoutSec $ReadyTimeoutSeconds
    $hwnd = Wait-MainWindowHandle -Process $activeProc

    # Open the seeded workspace via UI Automation (no mouse movement or global SendKeys).
    Open-Page -WindowHandle $hwnd -ButtonName 'Resume Bench' -Server $server -Path '/page/1'
    Start-Sleep -Seconds $SettleSeconds
    $memOneTab = Measure-TreeMemory -RootPid $activeProc.Id

    # Activate tabs 2..10 so every tab instantiates its WebView2 surface and loads its synthetic page.
    for ($t = 2; $t -le 10; $t++) {
        Open-Page -WindowHandle $hwnd -ButtonName "Page $t" -Server $server -Path "/page/$t"
        Start-Sleep -Milliseconds 150
    }
    $tenTabsReadySw = [System.Diagnostics.Stopwatch]::StartNew()
    Start-Sleep -Seconds $SettleSeconds
    $memTenTabs = Measure-TreeMemory -RootPid $activeProc.Id

    # Measure idle CPU across the whole process tree while 10 tabs are open.
    $idleCpu = Measure-TreeIdleCpu -RootPid $activeProc.Id -Seconds $IdleSeconds -LogicalProcessors $machine.logicalProcessors

    # Wait until at least $SuspendWaitSeconds have elapsed since all 9 background tabs became hidden.
    $remainingSuspendWait = [math]::Max(0, [int][math]::Ceiling($SuspendWaitSeconds - $tenTabsReadySw.Elapsed.TotalSeconds))
    if ($remainingSuspendWait -gt 0) {
        Start-Sleep -Seconds $remainingSuspendWait
    }
    $memTenTabsSuspended = Measure-TreeMemory -RootPid $activeProc.Id

    Stop-NagiTree -Process $activeProc
    $activeProc = $null
    $totalSw.Stop()

    $loadedTabs = 0
    for ($t = 1; $t -le 10; $t++) {
        if ($server.HitCount("/page/$t") -gt 0) { $loadedTabs++ }
    }

    $report = [ordered]@{
        schemaVersion = 1
        timestampUtc  = [DateTime]::UtcNow.ToString('o')
        build         = $BuildLabel
        durationSeconds = [math]::Round($totalSw.Elapsed.TotalSeconds, 1)
        machine       = $machine
        methodology   = [ordered]@{
            coldStartNote       = 'Fresh NAGI_DATA_DIR (new SQLite DB and WebView2 profile); NOT a cold OS disk cache.'
            warmStartNote       = 'Reused NAGI_DATA_DIR with existing SQLite DB and WebView2 UI profile.'
            syntheticPageBytes  = $server.PageBytes
            tabsLoadedVerified  = $loadedTabs
            suspendMode         = if ($UseMinuteSetting) { 'settings.suspendAfterMinutes' } else { 'env.NAGI_SUSPEND_AFTER_SECONDS' }
            suspendThresholdSec = if ($UseMinuteSetting) { 60 } else { $SuspendAfterSeconds }
            suspendWaitSec      = $SuspendWaitSeconds
            suspendedTabsNote   = '10 open tabs total: 1 active visible tab plus 9 hidden tabs. Hidden tabs suspend at the threshold; at twice the threshold those with nothing to lose are closed and reload when shown.'
        }
        startup = [ordered]@{
            cold = Get-Stats $coldSamples.ToArray()
            warm = Get-Stats $warmSamples.ToArray()
        }
        idleCpu = $idleCpu
        memory  = [ordered]@{
            oneTab              = $memOneTab
            tenTabs             = $memTenTabs
            tenTabsSuspended    = $memTenTabsSuspended
            suspensionDeltaMb   = [ordered]@{
                privateWorkingSetMb = [math]::Round($memTenTabsSuspended.privateWorkingSetMb - $memTenTabs.privateWorkingSetMb, 2)
                privateBytesMb      = [math]::Round($memTenTabsSuspended.privateBytesMb - $memTenTabs.privateBytesMb, 2)
            }
        }
    }

    $json = $report | ConvertTo-Json -Depth 8
    if ($OutJson) {
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($OutJson, $json + "`n", $utf8NoBom)
    }

    if ($JsonOnly) {
        Write-Output $json
    } else {
        Write-Output ''
        Write-Output ("Nagi measurement ({0})  |  {1}  |  {2} GB RAM  |  {3}  |  WebView2 {4}  |  {5}% scale" -f `
            $report.build, $machine.cpu, $machine.ramGb, $machine.windows, $machine.webview2Version, $machine.displayScalingPercent)
        Write-Output ('Note: Cold start = fresh NAGI_DATA_DIR (not cold OS disk cache). Suspend threshold = {0}s ({1}), waited {2}s.' -f `
            $report.methodology.suspendThresholdSec, $report.methodology.suspendMode, $report.methodology.suspendWaitSec)
        Write-Output ''
        $rows = @(
            [pscustomobject]@{ Metric = 'Cold start (fresh data dir)'; Value = "$($report.startup.cold.medianMs) ms median"; Detail = "range $($report.startup.cold.minMs)-$($report.startup.cold.maxMs) ms (n=$($report.startup.cold.runs))" }
            [pscustomobject]@{ Metric = 'Warm start (reused data dir)'; Value = "$($report.startup.warm.medianMs) ms median"; Detail = "range $($report.startup.warm.minMs)-$($report.startup.warm.maxMs) ms (n=$($report.startup.warm.runs))" }
            [pscustomobject]@{ Metric = 'Idle CPU (10 tabs, tree)'; Value = "$($idleCpu.systemPercent)% system / $($idleCpu.oneCorePercent)% 1-core"; Detail = "$($idleCpu.cpuMs) ms CPU over $($idleCpu.windowSeconds)s ($($idleCpu.processCount) procs)" }
            [pscustomobject]@{ Metric = 'Memory: 1 tab'; Value = "$($memOneTab.privateWorkingSetMb) MB PWS / $($memOneTab.privateBytesMb) MB Private"; Detail = "$($memOneTab.processCount) procs ($($memOneTab.webview2ProcessCount) WebView2)" }
            [pscustomobject]@{ Metric = 'Memory: 10 tabs'; Value = "$($memTenTabs.privateWorkingSetMb) MB PWS / $($memTenTabs.privateBytesMb) MB Private"; Detail = "$($memTenTabs.processCount) procs ($($memTenTabs.webview2ProcessCount) WebView2), $loadedTabs/10 loaded" }
            [pscustomobject]@{ Metric = 'Memory: 10 tabs asleep'; Value = "$($memTenTabsSuspended.privateWorkingSetMb) MB PWS / $($memTenTabsSuspended.privateBytesMb) MB Private"; Detail = "delta $($report.memory.suspensionDeltaMb.privateWorkingSetMb) MB PWS / $($report.memory.suspensionDeltaMb.privateBytesMb) MB Private" }
        )
        $rows | Format-Table -AutoSize | Out-String | Write-Output
        if (-not $OutJson) {
            Write-Output $json
        }
    }
} finally {
    if ($null -ne $activeProc) {
        Stop-NagiTree -Process $activeProc
    }
    foreach ($procId in @($script:TrackedRootPids)) {
        try {
            $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
            if ($p) { Stop-NagiTree -Process $p }
        } catch { }
    }
    if ($null -ne $server) {
        $server.Dispose()
    }
    if (Test-Path -LiteralPath $tempRoot) {
        for ($attempt = 0; $attempt -lt 5; $attempt++) {
            try {
                Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction Stop
                break
            } catch {
                Start-Sleep -Milliseconds 300
            }
        }
    }
}
