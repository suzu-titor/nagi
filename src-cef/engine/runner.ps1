$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Only for a disposable GitHub-hosted runner.'
}
Get-PSDrive -PSProvider FileSystem
# The OS volume has about 25 GiB free. The runner's scratch disk has about 220.
if ((Get-PSDrive D).Free -lt 150GB) { throw 'Not enough scratch space for Chromium.' }
$kits = 'C:\Program Files (x86)\Windows Kits\10'
Get-ChildItem "$kits\Include" -Name
$vs = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -requires Microsoft.VisualStudio.Component.VC.ATLMFC -property installationPath
if (!$vs) { throw 'Visual Studio with ATL and MFC is missing.' }
Write-Host $vs
$msvc = (Get-Content "$vs\VC\Auxiliary\Build\Microsoft.VCToolsVersion.default.txt").Trim()
if (!(Test-Path "$vs\VC\Tools\MSVC\$msvc\atlmfc\include\atlbase.h")) { throw 'Missing ATL.' }
"vs2026_install=$vs" >> $env:GITHUB_ENV
"MSVC_VERSION=$msvc" >> $env:GITHUB_ENV
$archive = 'D:\cef-archive'
New-Item -ItemType Directory $archive
"ARCHIVE=$archive" >> $env:GITHUB_ENV
