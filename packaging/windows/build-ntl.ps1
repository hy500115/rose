param(
    [string]$Archive = (Join-Path $PSScriptRoot "cache\WinNTL-11_3_2.zip"),
    [string]$SourceDirectory = (Join-Path $PSScriptRoot "cache\sources\WinNTL-11_3_2"),
    [string]$BuildDirectory = (Join-Path $PSScriptRoot "cache\build\ntl"),
    [string]$OutputDirectory = (Join-Path $PSScriptRoot "cache\deps\ntl")
)

$ErrorActionPreference = "Stop"
if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) {
    throw "缺少 WinNTL 压缩包：$Archive。先运行 fetch-assets.ps1。"
}
$expected = "7488f980ed1b84828f0baea1948233fec328047b27b33a0c3822820f13cc77e2"
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Archive).Hash.ToLowerInvariant()
if ($actual -ne $expected) { throw "WinNTL SHA-256 不匹配：$actual" }

if (-not (Test-Path -LiteralPath (Join-Path $SourceDirectory "src\GF2X.cpp"))) {
    Expand-Archive -LiteralPath $Archive -DestinationPath $SourceDirectory -Force
    $nested = Join-Path $SourceDirectory "WinNTL-11_3_2"
    if (Test-Path -LiteralPath $nested) {
        Get-ChildItem -LiteralPath $nested -Force | ForEach-Object {
            Move-Item -LiteralPath $_.FullName -Destination (Join-Path $SourceDirectory $_.Name) -Force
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
$source = Join-Path $PSScriptRoot "backends\ntl"
$ntlSource = (Resolve-Path -LiteralPath $SourceDirectory).Path.Replace("\", "/")
$line = "call `"$vcvars`" >nul && `"$cmake`" -S `"$source`" -B `"$BuildDirectory`" " +
    "-G Ninja -DCMAKE_BUILD_TYPE=Release -DNTL_SOURCE_DIR=`"$ntlSource`" && " +
    "`"$cmake`" --build `"$BuildDirectory`" --parallel 8"
& cmd.exe /d /s /c $line
if ($LASTEXITCODE -ne 0) { throw "WinNTL 构建失败。" }

New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
Copy-Item -LiteralPath (Join-Path $BuildDirectory "ntl.lib") `
    -Destination (Join-Path $OutputDirectory "ntl.lib") -Force
Copy-Item -LiteralPath (Join-Path $SourceDirectory "include") `
    -Destination (Join-Path $OutputDirectory "include") -Recurse -Force
Write-Host "[NTL] $OutputDirectory"
