param(
    [string]$NtlDirectory = (Join-Path $PSScriptRoot "cache\deps\ntl"),
    [string]$BuildDirectory = (Join-Path $PSScriptRoot "cache\build\gs"),
    [string]$OutputDirectory = (Join-Path $PSScriptRoot "cache\backends\gs")
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$source = Join-Path $repoRoot "demo\thirdparty\ptpsi-ccs23\gs.cpp"
$ntlInclude = Join-Path $NtlDirectory "include"
$ntlLibrary = Join-Path $NtlDirectory "ntl.lib"

if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
    throw "缺少 GS 源码：$source"
}
if (-not (Test-Path -LiteralPath $ntlLibrary -PathType Leaf)) {
    & (Join-Path $PSScriptRoot "build-ntl.ps1")
}
if (-not (Test-Path -LiteralPath $ntlLibrary -PathType Leaf)) {
    throw "缺少 WinNTL 库：$ntlLibrary"
}

$vsRoot = @(
    "${env:ProgramFiles}\Microsoft Visual Studio\2022\Community",
    "${env:ProgramFiles}\Microsoft Visual Studio\2022\Professional",
    "${env:ProgramFiles}\Microsoft Visual Studio\2022\Enterprise"
) | Where-Object {
    Test-Path -LiteralPath (Join-Path $_ "VC\Auxiliary\Build\vcvars64.bat")
} | Select-Object -First 1
if (-not $vsRoot) { throw "未找到 Visual Studio 2022 C++ 工具链。" }

New-Item -ItemType Directory -Force -Path $BuildDirectory, $OutputDirectory | Out-Null
$vcvars = Join-Path $vsRoot "VC\Auxiliary\Build\vcvars64.bat"
$outputExe = Join-Path $OutputDirectory "gs20.exe"
$compile = "call `"$vcvars`" >nul && cl /nologo /std:c++17 /O2 /EHsc /MD /utf-8 " +
    "/I`"$ntlInclude`" `"$source`" `"$ntlLibrary`" /Fe:`"$outputExe`""
& cmd.exe /d /s /c $compile
if ($LASTEXITCODE -ne 0) { throw "GS Windows 构建失败。" }

$redist = Get-ChildItem -LiteralPath (Join-Path $vsRoot "VC\Redist\MSVC") -Directory |
    Sort-Object Name -Descending |
    ForEach-Object { Join-Path $_.FullName "x64\Microsoft.VC143.CRT" } |
    Where-Object { Test-Path -LiteralPath $_ } |
    Select-Object -First 1
if ($redist) {
    Copy-Item -Path (Join-Path $redist "*.dll") -Destination $OutputDirectory -Force
}
Write-Host "[GS] $outputExe"
