param(
    [string]$SourceDirectory = (Join-Path $PSScriptRoot "cache\sources\llama.cpp"),
    [string]$BuildDirectory = (Join-Path $PSScriptRoot "cache\build\llama.cpp"),
    [string]$OutputDirectory = (Join-Path $PSScriptRoot "cache\llm"),
    [string]$Repository = "https://gitcode.com/gh_mirrors/ll/llama.cpp.git",
    [string]$Revision = "b13494"
)

$ErrorActionPreference = "Stop"
if (-not (Test-Path -LiteralPath (Join-Path $SourceDirectory "CMakeLists.txt"))) {
    $parent = Split-Path -Parent $SourceDirectory
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
    git clone --depth 1 --branch $Revision $Repository $SourceDirectory
    if ($LASTEXITCODE -ne 0) { throw "llama.cpp 源码下载失败。" }
}

$vsWhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (-not (Test-Path -LiteralPath $vsWhere)) {
    throw "未找到 Visual Studio Installer。"
}
$vsRoot = (& $vsWhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 `
    -property installationPath | Select-Object -First 1)
if (-not $vsRoot) {
    $vsRoot = @(
        "${env:ProgramFiles}\Microsoft Visual Studio\2022\Community",
        "${env:ProgramFiles}\Microsoft Visual Studio\2022\Professional",
        "${env:ProgramFiles}\Microsoft Visual Studio\2022\Enterprise"
    ) | Where-Object {
        Test-Path -LiteralPath (Join-Path $_ "VC\Auxiliary\Build\vcvars64.bat")
    } | Select-Object -First 1
}
if (-not $vsRoot) { throw "未找到带 C++ 工具链的 Visual Studio 2022。" }
$vcvars = Join-Path $vsRoot "VC\Auxiliary\Build\vcvars64.bat"
$cmake = Join-Path $vsRoot "Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe"
if (-not (Test-Path -LiteralPath $cmake)) {
    $cmake = (Get-Command cmake -ErrorAction Stop).Source
}

New-Item -ItemType Directory -Force -Path $BuildDirectory, $OutputDirectory | Out-Null
$configure = "`"$cmake`" -S `"$SourceDirectory`" -B `"$BuildDirectory`" -G Ninja " +
    "-DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=OFF -DLLAMA_BUILD_TESTS=OFF " +
    "-DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_SERVER=ON -DLLAMA_OPENSSL=OFF " +
    "-DLLAMA_CURL=OFF -DBUILD_SHARED_LIBS=ON"
$build = "`"$cmake`" --build `"$BuildDirectory`" --target llama-server --parallel 8"
& cmd.exe /d /s /c "call `"$vcvars`" >nul && $configure && $build"
if ($LASTEXITCODE -ne 0) { throw "llama.cpp 编译失败。" }

$copied = 0
$runtimeSource = Join-Path $BuildDirectory "bin"
if (-not (Test-Path -LiteralPath $runtimeSource)) {
    $runtimeSource = $BuildDirectory
}
Get-ChildItem -LiteralPath $runtimeSource -File |
    Where-Object { $_.Extension -in @(".exe", ".dll") } |
    ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $OutputDirectory $_.Name) -Force
        $copied++
    }
if (-not (Test-Path -LiteralPath (Join-Path $OutputDirectory "llama-server.exe"))) {
    throw "构建完成但未找到 llama-server.exe。"
}

$license = Join-Path $SourceDirectory "LICENSE"
if (Test-Path -LiteralPath $license) {
    Copy-Item -LiteralPath $license -Destination (Join-Path $OutputDirectory "LICENSE-llama.cpp") -Force
}
$redistRoot = Join-Path $vsRoot "VC\Redist\MSVC"
$redist = Get-ChildItem -LiteralPath $redistRoot -Directory -ErrorAction SilentlyContinue |
    Sort-Object Name -Descending |
    ForEach-Object { Join-Path $_.FullName "x64\Microsoft.VC143.CRT" } |
    Where-Object { Test-Path -LiteralPath $_ } |
    Select-Object -First 1
if ($redist) {
    Copy-Item -Path (Join-Path $redist "*.dll") -Destination $OutputDirectory -Force
}
@{
    repository = $Repository
    revision = $Revision
    binary = "llama-server.exe"
    cpu = $true
    generated_at = (Get-Date).ToString("o")
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $OutputDirectory "runtime.json") -Encoding UTF8
Write-Host "[llama.cpp] copied $copied runtime files to $OutputDirectory"
