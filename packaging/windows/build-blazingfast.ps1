param(
    [string]$Msys2Root = "",
    [string]$BuildDirectory = (Join-Path $PSScriptRoot "cache\build\blazingfast"),
    [string]$OutputDirectory = (Join-Path $PSScriptRoot "cache\backends\psi2p")
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$sourceRoot = Join-Path $repoRoot "sources\backends\blazingfast-psi"
$source = Join-Path $sourceRoot "src\alice.cpp"
if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
    throw "缺少 BlazingFastPSI Windows 源码：$source"
}

if (-not $Msys2Root) {
    $Msys2Root = @(
        $env:MSYS2_ROOT,
        (Join-Path $PSScriptRoot "cache\msys2\msys64"),
        "C:\msys64"
    ) | Where-Object {
        $_ -and (Test-Path -LiteralPath (Join-Path $_ "ucrt64\bin\g++.exe"))
    } | Select-Object -First 1
}
if (-not $Msys2Root) {
    throw "未找到含 UCRT64 GCC/OpenMP 的 MSYS2。请安装 mingw-w64-ucrt-x86_64-libgomp 后设置 -Msys2Root。"
}
$Msys2Root = (Resolve-Path -LiteralPath $Msys2Root).Path
$ucrt = Join-Path $Msys2Root "ucrt64"
$gxx = Join-Path $ucrt "bin\g++.exe"
$gcc = Join-Path $ucrt "bin\gcc.exe"
if (-not (Test-Path -LiteralPath $gxx) -or -not (Test-Path -LiteralPath $gcc)) {
    throw "MSYS2 UCRT64 工具链不完整：$Msys2Root"
}
$env:PATH = "$ucrt\bin;$(Join-Path $Msys2Root 'usr\bin');$env:PATH"

New-Item -ItemType Directory -Force -Path $BuildDirectory, $OutputDirectory | Out-Null
$aliceObject = Join-Path $BuildDirectory "alice.o"
$packedObject = Join-Path $BuildDirectory "PackedArraySIMD.o"
$outputExe = Join-Path $OutputDirectory "alice.exe"

$cxxArgs = @(
    "-O3", "-fopenmp", "-std=c++17", "-Wall", "-Wno-ignored-attributes",
    "-I$sourceRoot\src", "-I$sourceRoot\PackedArray",
    "-I$sourceRoot\emp-tool", "-I$ucrt\include",
    "-c", $source, "-o", $aliceObject
)
& $gxx @cxxArgs
if ($LASTEXITCODE -ne 0) { throw "BlazingFastPSI alice.cpp 编译失败。" }
& $gcc -O3 -DNDEBUG -c (Join-Path $sourceRoot "PackedArray\PackedArraySIMD.c") -o $packedObject
if ($LASTEXITCODE -ne 0) { throw "PackedArraySIMD.c 编译失败。" }
& $gxx -fopenmp -o $outputExe $aliceObject $packedObject -lcrypto -lgmp -lws2_32
if ($LASTEXITCODE -ne 0) { throw "BlazingFastPSI 链接失败。" }

foreach ($dll in @(
    "libgcc_s_seh-1.dll", "libgomp-1.dll",
    "libstdc++-6.dll", "libwinpthread-1.dll"
)) {
    $sourceDll = Join-Path $ucrt "bin\$dll"
    if (-not (Test-Path -LiteralPath $sourceDll)) {
        throw "缺少运行库：$sourceDll"
    }
    Copy-Item -LiteralPath $sourceDll -Destination (Join-Path $OutputDirectory $dll) -Force
}
Write-Host "[BlazingFastPSI] $outputExe"
