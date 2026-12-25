# Compiling takes seconds on a busy computer, so each version of a piece of code is
# compiled once. Dot-source this and call Add-Compiled with the C#.
function Add-Compiled([string]$Source) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $hash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Source))).Replace('-', '').Substring(0, 16)
  $cache = Join-Path $PSScriptRoot '..\..\node_modules\.cache\nagi-desktop-tests'
  $library = Join-Path $cache "$hash.dll"
  if (-not (Test-Path $library)) {
    $null = New-Item -ItemType Directory -Force $cache
    $own = Join-Path $cache "$hash-$PID.dll"
    Add-Type -TypeDefinition $Source -OutputAssembly $own
    # Another test may have been first. Then that one is used.
    try { Move-Item $own $library } catch { Remove-Item $own -ErrorAction SilentlyContinue }
  }
  Add-Type -Path (Resolve-Path $library).Path
}
