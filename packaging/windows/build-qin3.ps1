param(
    [Parameter(Mandatory = $true)][string]$LibOteSource,
    [Parameter(Mandatory = $true)][string]$LibOteBuild,
    [Parameter(Mandatory = $true)][string]$RelicInclude,
    [Parameter(Mandatory = $true)][string]$RelicLib,
    [Parameter(Mandatory = $true)][string]$NtlInclude,
    [Parameter(Mandatory = $true)][string]$NtlLib,
    [Parameter(Mandatory = $true)][string]$BoostInclude,
    [string]$BoostLibDirectory = "",
    [Parameter(Mandatory = $true)][string]$BitpolyLib,
    [Parameter(Mandatory = $true)][string]$CoprotoLib,
    [Parameter(Mandatory = $true)][string]$MacoroLib,
    [string]$BuildDirectory = (Join-Path $PSScriptRoot "cache\build\qin3"),
    [string]$OutputDirectory = (Join-Path $PSScriptRoot "cache\backends\qin3")
)

$ErrorActionPreference = "Stop"
if (-not $BoostLibDirectory) {
    $BoostLibDirectory = Split-Path -Parent $BitpolyLib
}
$boostLibs = @(
    Get-ChildItem -LiteralPath $BoostLibDirectory -Filter "libboost_*-vc143-mt-x64-1_86.lib" |
        Select-Object -ExpandProperty FullName
) -join ";"
if (-not $boostLibs) { throw "未找到 Boost 1.86 MSVC 静态库。" }

$vsRoot = @(
    "${env:ProgramFiles}\Microsoft Visual Studio\2022\Community",
    "${env:ProgramFiles}\Microsoft Visual Studio\2022\Professional",
    "${env:ProgramFiles}\Microsoft Visual Studio\2022\Enterprise"
) | Where-Object {
    Test-Path -LiteralPath (Join-Path $_ "VC\Auxiliary\Build\vcvars64.bat")
} | Select-Object -First 1
if (-not $vsRoot) { throw "未找到 Visual Studio 2022 C++ 工具链。" }
$vcvars = Join-Path $vsRoot "VC\Auxiliary\Build\vcvars64.bat"
$cmake = Join-Path $vsRoot "Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe"
$project = Join-Path $PSScriptRoot "backends\qin3"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path

$arguments = @(
    "-DCMAKE_BUILD_TYPE=Release",
    "-DQIN3_SOURCE_DIR=$repoRoot\sources\myPSI-Qin-3",
    "-DLIBOTE_SOURCE_DIR=$LibOteSource",
    "-DLIBOTE_BUILD_DIR=$LibOteBuild",
    "-DRELIC_INCLUDE_DIR=$RelicInclude",
    "-DRELIC_LIBRARY=$RelicLib",
    "-DNTL_INCLUDE_DIR=$NtlInclude",
    "-DNTL_LIBRARY=$NtlLib",
    "-DBOOST_INCLUDE_DIR=$BoostInclude",
    "-DBITPOLYMUL_LIBRARY=$BitpolyLib",
    "-DCOPROTO_LIBRARY=$CoprotoLib",
    "-DMACORO_LIBRARY=$MacoroLib",
    "-DBOOST_LIBRARIES=$boostLibs"
) | ForEach-Object { "`"$_`"" }
$configure = "`"$cmake`" -S `"$project`" -B `"$BuildDirectory`" -G Ninja $($arguments -join ' ')"
$build = "`"$cmake`" --build `"$BuildDirectory`" --target frontend --parallel 4"
& cmd.exe /d /s /c "call `"$vcvars`" >nul && $configure && $build"
if ($LASTEXITCODE -ne 0) { throw "Qin-3 Windows 原生构建失败。" }

New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
Copy-Item -LiteralPath (Join-Path $BuildDirectory "bin\frontend.exe") `
    -Destination (Join-Path $OutputDirectory "frontend.exe") -Force
$redist = Get-ChildItem -LiteralPath (Join-Path $vsRoot "VC\Redist\MSVC") -Directory |
    Sort-Object Name -Descending |
    ForEach-Object { Join-Path $_.FullName "x64\Microsoft.VC143.CRT" } |
    Where-Object { Test-Path -LiteralPath $_ } |
    Select-Object -First 1
if ($redist) {
    Copy-Item -Path (Join-Path $redist "*.dll") -Destination $OutputDirectory -Force
}
Write-Host "[Qin-3] $OutputDirectory\frontend.exe"
