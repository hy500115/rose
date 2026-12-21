param(
    [string]$Msys2Root = "",
    [string]$BuildDirectory = (Join-Path $PSScriptRoot "cache\build\mpspdz"),
    [string]$OutputDirectory = (Join-Path $PSScriptRoot "cache\backends\mpspdz")
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$sourceRoot = Join-Path $repoRoot "sources\backends\mp-spdz"
if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot "compile.py") -PathType Leaf)) {
    throw "缺少 MP-SPDZ Windows 源码：$sourceRoot"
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
    throw "未找到 MSYS2 UCRT64。请安装 gcc、make、boost、gmp、libsodium、openssl 后设置 -Msys2Root。"
}
$Msys2Root = (Resolve-Path -LiteralPath $Msys2Root).Path
$bash = Join-Path $Msys2Root "usr\bin\bash.exe"
if (-not (Test-Path -LiteralPath $bash -PathType Leaf)) {
    throw "MSYS2 缺少 bash：$bash"
}

New-Item -ItemType Directory -Force -Path $BuildDirectory, $OutputDirectory | Out-Null
if (-not (Test-Path -LiteralPath (Join-Path $BuildDirectory "compile.py"))) {
    Copy-Item -Path (Join-Path $sourceRoot "*") -Destination $BuildDirectory -Recurse -Force
} else {
    Get-ChildItem -LiteralPath $sourceRoot -Recurse -File | ForEach-Object {
        $relative = $_.FullName.Substring($sourceRoot.Length + 1)
        $target = Join-Path $BuildDirectory $relative
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
        Copy-Item -LiteralPath $_.FullName -Destination $target -Force
    }
}

$buildPosix = (& $bash -lc "cygpath -u '$($BuildDirectory.Replace('\','/'))'").Trim()
$jobs = [Math]::Max(1, [Math]::Min([Environment]::ProcessorCount, 12))
& $bash -lc "export PATH=/ucrt64/bin:/usr/bin:`$PATH; cd '$buildPosix' && make -j$jobs emulate.x"
if ($LASTEXITCODE -ne 0) { throw "MP-SPDZ emulate.x 构建失败。" }

$builtExe = Join-Path $BuildDirectory "emulate.x"
if (-not (Test-Path -LiteralPath $builtExe -PathType Leaf)) {
    throw "未生成 emulate.x：$builtExe"
}

New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
Copy-Item -LiteralPath $builtExe -Destination (Join-Path $OutputDirectory "emulate.x") -Force
foreach ($name in @("compile.py", "CONFIG", "CONFIG.mine", "LICENSE")) {
    $candidate = Join-Path $BuildDirectory $name
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        Copy-Item -LiteralPath $candidate -Destination (Join-Path $OutputDirectory $name) -Force
    }
}
foreach ($directory in @("Compiler", "Programs\Circuits")) {
    $sourceDir = Join-Path $BuildDirectory $directory
    $targetDir = Join-Path $OutputDirectory $directory
    New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
    Copy-Item -Path (Join-Path $sourceDir "*") -Destination $targetDir -Recurse -Force
}
foreach ($directory in @(
    "Programs\Source", "Programs\Bytecode", "Programs\Schedules",
    "Programs\Functions", "Programs\Public-Input", "Player-Data"
)) {
    New-Item -ItemType Directory -Force -Path (Join-Path $OutputDirectory $directory) | Out-Null
}

$dllNames = @()
$ldd = & $bash -lc "export PATH=/ucrt64/bin:/usr/bin:`$PATH; cd '$buildPosix' && ldd emulate.x"
foreach ($line in $ldd) {
    if ($line -match '/ucrt64/bin/([^ ]+\.dll)') {
        $dllNames += $Matches[1]
    }
}
foreach ($dll in ($dllNames | Sort-Object -Unique)) {
    $sourceDll = Join-Path $Msys2Root "ucrt64\bin\$dll"
    if (-not (Test-Path -LiteralPath $sourceDll)) {
        throw "缺少 MP-SPDZ 运行库：$sourceDll"
    }
    Copy-Item -LiteralPath $sourceDll -Destination (Join-Path $OutputDirectory $dll) -Force
}
Write-Host "[MP-SPDZ] $OutputDirectory\emulate.x"
