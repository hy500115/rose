param(
    [string[]]$DependencyPrefixes = @(),
    [string]$RelicLibrary = "",
    [string]$RelicInclude = "",
    [string]$BoostInclude = "",
    [string]$BuildDirectory = (Join-Path $PSScriptRoot "cache\build\volepsi"),
    [string]$OutputDirectory = (Join-Path $PSScriptRoot "cache\backends\volepsi")
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$source = Join-Path $repoRoot "sources\backends\volepsi"
if (-not (Test-Path -LiteralPath (Join-Path $source "CMakeLists.txt") -PathType Leaf)) {
    throw "缺少 VolePSI Windows 源码：$source"
}
if (-not $DependencyPrefixes -or $DependencyPrefixes.Count -eq 0) {
    $defaultDeps = Join-Path $PSScriptRoot "cache\deps\volepsi"
    if (Test-Path -LiteralPath $defaultDeps) {
        $DependencyPrefixes = @($defaultDeps)
    }
}
if (-not $DependencyPrefixes -or $DependencyPrefixes.Count -eq 0) {
    throw "需要提供已安装的 libOTe/cryptoTools/coproto/macoro/Boost/RELIC 依赖前缀（-DependencyPrefixes）。"
}

$DependencyPrefixes = $DependencyPrefixes | ForEach-Object {
    (Resolve-Path -LiteralPath $_).Path
}
if (-not $RelicLibrary) {
    $RelicLibrary = ($DependencyPrefixes | ForEach-Object {
        Join-Path $_ "lib\relic_s.lib"
    } | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1)
}
if (-not $RelicInclude) {
    $RelicInclude = ($DependencyPrefixes | ForEach-Object {
        Join-Path $_ "include"
    } | Where-Object { Test-Path -LiteralPath (Join-Path $_ "relic\relic.h") } | Select-Object -First 1)
}
if (-not $BoostInclude) {
    $BoostInclude = ($DependencyPrefixes | ForEach-Object {
        Join-Path $_ "include\boost-1_86"
    } | Where-Object { Test-Path -LiteralPath (Join-Path $_ "boost\version.hpp") } | Select-Object -First 1)
}
if (-not $RelicLibrary -or -not $RelicInclude -or -not $BoostInclude) {
    throw "无法定位 RELIC 或 Boost 1.86 头文件。请显式传入 -RelicLibrary/-RelicInclude/-BoostInclude。"
}

# Normalize two known upstream package-export quirks in the local dependency
# cache without touching the repository source.
foreach ($prefix in $DependencyPrefixes) {
    $coprotoTargets = Join-Path $prefix "lib\cmake\coproto\coprotoTargets.cmake"
    if (Test-Path -LiteralPath $coprotoTargets -PathType Leaf) {
        $content = Get-Content -LiteralPath $coprotoTargets -Raw
        if ($content -notmatch 'coprotoTargets-release\.cmake') {
            Add-Content -LiteralPath $coprotoTargets -Value "`ninclude(`"`${CMAKE_CURRENT_LIST_DIR}/coprotoTargets-release.cmake`")"
            $content = Get-Content -LiteralPath $coprotoTargets -Raw
        }
        if ($content -notmatch 'add_library\(macoro ALIAS macoro::macoro\)') {
            $content = $content.Replace(
                "add_library(coproto::coproto STATIC IMPORTED)",
                "add_library(coproto::coproto STATIC IMPORTED)`nif(TARGET macoro::macoro AND NOT TARGET macoro)`n  add_library(macoro ALIAS macoro::macoro)`nendif()")
            Set-Content -LiteralPath $coprotoTargets -Value $content -Encoding ASCII
        }
    }
    $cryptoConfig = Join-Path $prefix "lib\cmake\cryptoTools\cryptoToolsConfig.cmake"
    if (Test-Path -LiteralPath $cryptoConfig -PathType Leaf) {
        $content = Get-Content -LiteralPath $cryptoConfig -Raw
        if ($content -notmatch 'add_library\(coproto ALIAS coproto::coproto\)') {
            $content += "`nif(TARGET coproto::coproto AND NOT TARGET coproto)`n    add_library(coproto ALIAS coproto::coproto)`nendif()`n"
            Set-Content -LiteralPath $cryptoConfig -Value $content -Encoding ASCII
        }
    }
}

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

New-Item -ItemType Directory -Force -Path $BuildDirectory, $OutputDirectory | Out-Null
$prefixPath = $DependencyPrefixes -join ";"
$flags = "/EHsc /GR /DWIN32 /D_WINDOWS /utf-8 /D_ENABLE_EXTENDED_ALIGNED_STORAGE /I$($BoostInclude.Replace('\','/'))"
$arguments = @(
    "-S", "`"$source`"",
    "-B", "`"$BuildDirectory`"",
    "-G", "Ninja",
    "-DCMAKE_BUILD_TYPE=Release",
    "-DCMAKE_PREFIX_PATH=`"$prefixPath`"",
    "-DCMAKE_CXX_FLAGS=`"$flags`"",
    "-DRLC_LIBRARY=`"$($RelicLibrary.Replace('\','/'))`"",
    "-DRLC_INCLUDE_DIR=`"$($RelicInclude.Replace('\','/'))`"",
    "-DFETCH_AUTO=OFF",
    "-DVOLE_PSI_ENABLE_BOOST=ON",
    "-DVOLE_PSI_ENABLE_OPENSSL=OFF",
    "-DVOLE_PSI_ENABLE_SODIUM=OFF",
    "-DVOLE_PSI_ENABLE_RELIC=ON",
    "-DVOLE_PSI_ENABLE_BITPOLYMUL=OFF",
    "-DVOLE_PSI_ENABLE_MPSI=OFF",
    "-DVOLE_PSI_ENABLE_CPSI=OFF",
    "-DVOLE_PSI_ENABLE_GMW=OFF",
    "-DVOLE_PSI_ENABLE_OPPRF=OFF"
) -join " "
$configure = "call `"$vcvars`" >nul && `"$cmake`" $arguments && " +
    "`"$cmake`" --build `"$BuildDirectory`" --target frontend --parallel 8"
& cmd.exe /d /s /c $configure
if ($LASTEXITCODE -ne 0) { throw "VolePSI Windows 构建失败。" }

$frontend = Join-Path $BuildDirectory "frontend\frontend.exe"
if (-not (Test-Path -LiteralPath $frontend -PathType Leaf)) {
    throw "未生成 VolePSI frontend.exe：$frontend"
}
Copy-Item -LiteralPath $frontend -Destination (Join-Path $OutputDirectory "frontend.exe") -Force
$redist = Get-ChildItem -LiteralPath (Join-Path $vsRoot "VC\Redist\MSVC") -Directory |
    Sort-Object Name -Descending |
    ForEach-Object { Join-Path $_.FullName "x64\Microsoft.VC143.CRT" } |
    Where-Object { Test-Path -LiteralPath $_ } |
    Select-Object -First 1
if ($redist) {
    Copy-Item -Path (Join-Path $redist "*.dll") -Destination $OutputDirectory -Force
}
Write-Host "[VolePSI] $OutputDirectory\frontend.exe"
