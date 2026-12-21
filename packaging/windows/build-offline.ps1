param(
    [string]$CacheDirectory = (Join-Path $PSScriptRoot "cache"),
    [string]$BackendsDirectory = "",
    [string]$OutputDirectory = "",
    [switch]$AllowIncomplete,
    [switch]$SkipArchive
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$demoRoot = Join-Path $repoRoot "demo"
if (-not $OutputDirectory) {
    $OutputDirectory = Join-Path $repoRoot "outputs"
}
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null

$assetsManifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot "runtime-assets.json") -Raw -Encoding UTF8 |
    ConvertFrom-Json
$version = [string]$assetsManifest.release
$requiredBackends = @(
    @{ Name = "qin3"; File = "frontend.exe" },
    @{ Name = "gs"; File = "gs20.exe" },
    @{ Name = "mpspdz"; File = "emulate.x" },
    @{ Name = "psi2p"; File = "alice.exe" },
    @{ Name = "volepsi"; File = "frontend.exe" }
)
$stamp = Get-Date -Format "yyyyMMdd-HHmm"
$stageRoot = Join-Path ([IO.Path]::GetTempPath()) ("psi-offline-" + [guid]::NewGuid().ToString("N"))
$stage = Join-Path $stageRoot "PSI-Demo-Offline"
New-Item -ItemType Directory -Force -Path $stage | Out-Null

function Assert-OrWarn {
    param([string]$Message)
    if ($AllowIncomplete) {
        Write-Warning $Message
    } else {
        throw $Message
    }
}

function Assert-FileHash {
    param([string]$Path, [string]$Expected, [string]$Label)
    if (-not $Expected) { return }
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
    if ($actual -ne $Expected.ToLowerInvariant()) {
        throw "$Label SHA-256 不匹配：期望 $Expected，实际 $actual"
    }
}

function Copy-FilteredTree {
    param(
        [Parameter(Mandatory = $true)][string]$Source,
        [Parameter(Mandatory = $true)][string]$Destination
    )
    New-Item -ItemType Directory -Force -Path $Destination | Out-Null
    Get-ChildItem -LiteralPath $Source -Recurse -Force | ForEach-Object {
        $relative = $_.FullName.Substring($Source.Length + 1)
        if ($relative -match '(^|[\\/])(__pycache__|state|bin|out)([\\/]|$)') { return }
        if ($_.PSIsContainer) {
            New-Item -ItemType Directory -Force -Path (Join-Path $Destination $relative) | Out-Null
            return
        }
        if ($_.Name -match '\.(pyc|pyo|log|pid|bak)$') { return }
        if ($_.Name -in @(
            "remote-backend.txt", "remote-paper.txt", "remote-mpc.txt",
            "distributed-nodes.json", "psi2p-nodes.json", "backend.env", "llm.env"
        )) { return }
        $target = Join-Path $Destination $relative
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
        Copy-Item -LiteralPath $_.FullName -Destination $target -Force
    }
}

Write-Host "[package] stage $stage"
Copy-FilteredTree -Source $demoRoot -Destination (Join-Path $stage "app")
$localDistributed = @{
    enabled = $false
    port_base = 1320
    token = ""
    nodes = @(
        @{
            name = "本机离线节点"
            url = "http://127.0.0.1:8787"
            advertise_host = "127.0.0.1"
            roles = @(0, 1, 2)
        }
    )
} | ConvertTo-Json -Depth 6
Set-Content -LiteralPath (Join-Path $stage "app\distributed-nodes.json") `
    -Value $localDistributed -Encoding UTF8
New-Item -ItemType Directory -Force -Path (Join-Path $stage "runtime") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stage "config") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stage "state") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stage "licenses") | Out-Null

$pythonZip = Join-Path $CacheDirectory $assetsManifest.assets.python.file
if (-not (Test-Path -LiteralPath $pythonZip)) {
    Assert-OrWarn "缺少 Python 便携运行时：$pythonZip。先运行 fetch-assets.ps1。"
} else {
    Assert-FileHash -Path $pythonZip `
        -Expected $assetsManifest.assets.python.sha256 -Label "Python"
    $pythonRuntime = Join-Path $stage "runtime\python"
    Expand-Archive -LiteralPath $pythonZip -DestinationPath $pythonRuntime -Force
    $pth = Get-ChildItem -LiteralPath $pythonRuntime -Filter "python*._pth" | Select-Object -First 1
    if ($pth) {
        $content = Get-Content -LiteralPath $pth.FullName -Raw
        if ($content -notmatch '(?m)^import site\s*$') {
            Add-Content -LiteralPath $pth.FullName -Value "`r`nimport site" -Encoding ASCII
        }
    }
}

$llamaZip = Join-Path $CacheDirectory $assetsManifest.assets.llama_cpp.file
$llamaBuilt = Join-Path $CacheDirectory "llm"
if (Test-Path -LiteralPath (Join-Path $llamaBuilt "llama-server.exe")) {
    $llamaRuntime = Join-Path $stage "runtime\llm"
    New-Item -ItemType Directory -Force -Path $llamaRuntime | Out-Null
    Get-ChildItem -LiteralPath $llamaBuilt -File | Where-Object {
        $_.Extension -in @(".exe", ".dll") -or $_.Name -like "LICENSE*" -or $_.Name -eq "runtime.json"
    } | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $llamaRuntime $_.Name) -Force
    }
} elseif (-not $assetsManifest.assets.llama_cpp.file -or
          -not (Test-Path -LiteralPath $llamaZip -PathType Leaf)) {
    Assert-OrWarn "缺少本地模型运行库：请运行 build-llama.ps1 或准备 $llamaZip。"
} else {
    $llamaTemp = Join-Path $stageRoot "llama-temp"
    $llamaRuntime = Join-Path $stage "runtime\llm"
    Expand-Archive -LiteralPath $llamaZip -DestinationPath $llamaTemp -Force
    New-Item -ItemType Directory -Force -Path $llamaRuntime | Out-Null
    Get-ChildItem -LiteralPath $llamaTemp -Recurse -File | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $llamaRuntime $_.Name) -Force
    }
    if (-not (Test-Path -LiteralPath (Join-Path $llamaRuntime "llama-server.exe"))) {
        Assert-OrWarn "llama.cpp 压缩包中没有 llama-server.exe。"
    }
}

$modelFile = Join-Path $CacheDirectory $assetsManifest.assets.qwen_model.file
if (-not (Test-Path -LiteralPath $modelFile)) {
    Assert-OrWarn "缺少本地大模型：$modelFile。"
} else {
    Assert-FileHash -Path $modelFile `
        -Expected $assetsManifest.assets.qwen_model.sha256 -Label "Qwen2.5-3B"
    $modelRuntime = Join-Path $stage "runtime\models"
    New-Item -ItemType Directory -Force -Path $modelRuntime | Out-Null
    Copy-Item -LiteralPath $modelFile -Destination $modelRuntime -Force
    $modelLicense = Join-Path $CacheDirectory "LICENSE-qwen2.5-3b.txt"
    if (Test-Path -LiteralPath $modelLicense) {
        Copy-Item -LiteralPath $modelLicense -Destination $modelRuntime -Force
    }
}

if ($BackendsDirectory) {
    if (-not (Test-Path -LiteralPath $BackendsDirectory)) {
        Assert-OrWarn "未找到原生后端目录：$BackendsDirectory"
    } else {
        Copy-Item -LiteralPath $BackendsDirectory -Destination (Join-Path $stage "runtime\backends") -Recurse -Force
    }
} else {
    $cachedBackends = Join-Path $CacheDirectory "backends"
    if (Test-Path -LiteralPath $cachedBackends) {
        Copy-Item -LiteralPath $cachedBackends -Destination (Join-Path $stage "runtime\backends") -Recurse -Force
    } else {
        Assert-OrWarn "没有原生后端目录；当前包只能运行离线演示，不能运行真实 Qin-3。"
    }
}

$backendRoot = Join-Path $stage "runtime\backends"
foreach ($requirement in $requiredBackends) {
    $requiredPath = Join-Path $backendRoot (Join-Path $requirement.Name $requirement.File)
    if (-not (Test-Path -LiteralPath $requiredPath -PathType Leaf)) {
        Assert-OrWarn "完整发布包缺少后端：$($requirement.Name)/$($requirement.File)"
    }
}
if (-not (Test-Path -LiteralPath (Join-Path $backendRoot "mpspdz\compile.py") -PathType Leaf)) {
    Assert-OrWarn "MP-SPDZ 运行时缺少 compile.py。"
}

$cachedPosix = Join-Path $CacheDirectory "posix"
if (Test-Path -LiteralPath $cachedPosix) {
    Copy-Item -LiteralPath $cachedPosix -Destination (Join-Path $stage "runtime\posix") -Recurse -Force
}
$cachedOpenssl = Join-Path $CacheDirectory "openssl"
if (Test-Path -LiteralPath $cachedOpenssl) {
    Copy-Item -LiteralPath $cachedOpenssl -Destination (Join-Path $stage "runtime\openssl") -Recurse -Force
}
New-Item -ItemType Directory -Force -Path (Join-Path $stage "runtime\openssl") | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "openssl.cnf") `
    -Destination (Join-Path $stage "runtime\openssl\openssl.cnf") -Force

$launcher = Join-Path $stage "PSI-Launcher.exe"
& (Join-Path $PSScriptRoot "build-launcher.ps1") -OutputPath $launcher

$launchCmd = @"
@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist "PSI-Launcher.exe" (
  echo PSI-Launcher.exe missing. Please extract the full archive again.
  pause
  exit /b 2
)
start "" "PSI-Launcher.exe"
"@
Set-Content -LiteralPath (Join-Path $stage "启动PSI演示.cmd") -Value $launchCmd -Encoding UTF8

Copy-Item -LiteralPath (Join-Path $PSScriptRoot "OFFLINE-README.txt") `
    -Destination (Join-Path $stage "README-离线使用.txt") -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "THIRD_PARTY_NOTICES.md") `
    -Destination (Join-Path $stage "licenses\THIRD_PARTY_NOTICES.md") -Force
Copy-Item -LiteralPath (Join-Path $repoRoot "README.md") `
    -Destination (Join-Path $stage "licenses\PROJECT_README.md") -Force

$backendComponents = @()
if (Test-Path -LiteralPath $backendRoot) {
    Get-ChildItem -LiteralPath $backendRoot -Directory | ForEach-Object {
        $backendComponents += $_.Name
    }
}
$manifest = [ordered]@{
    schema = 1
    release = $version
    edition = "windows-x64-offline"
    generated_at = (Get-Date).ToString("o")
    offline = $true
    targets = @("Windows 10 x64", "Windows 11 x64")
    python = [ordered]@{
        version = $assetsManifest.assets.python.version
        bundled = Test-Path -LiteralPath (Join-Path $stage "runtime\python\python.exe")
    }
    local_llm = [ordered]@{
        runtime = $assetsManifest.assets.llama_cpp.version
        model = $assetsManifest.assets.qwen_model.version
        bundled = (
            (Test-Path -LiteralPath (Join-Path $stage "runtime\llm\llama-server.exe")) -and
            (Test-Path -LiteralPath (Join-Path $stage "runtime\models\$($assetsManifest.assets.qwen_model.file)"))
        )
    }
    backends = $backendComponents
    paper_backends = [ordered]@{
        gs = (Test-Path -LiteralPath (Join-Path $backendRoot "gs\gs20.exe"))
        mpspdz_fcount = (Test-Path -LiteralPath (Join-Path $backendRoot "mpspdz\emulate.x"))
        blazingfast_psi = (Test-Path -LiteralPath (Join-Path $backendRoot "psi2p\alice.exe"))
        volepsi = (Test-Path -LiteralPath (Join-Path $backendRoot "volepsi\frontend.exe"))
    }
    network_policy = "loopback-only-no-external-services"
}
$manifest | ConvertTo-Json -Depth 8 |
    Set-Content -LiteralPath (Join-Path $stage "config\offline-manifest.json") -Encoding UTF8

$packageManifest = Join-Path $PSScriptRoot "package-manifest.json"
if (Test-Path -LiteralPath $packageManifest) {
    Copy-Item -LiteralPath $packageManifest -Destination (Join-Path $stage "config\package-manifest.json") -Force
}

if ($SkipArchive) {
    Write-Host "[package] stage ready: $stage"
    return
}

$zip = Join-Path $OutputDirectory ("PSI-Demo-Windows-x64-Offline-$version-$stamp.zip")
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory(
    $stage, $zip, [IO.Compression.CompressionLevel]::Optimal, $true)
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$zip.sha256.txt" -Value "$hash  $(Split-Path -Leaf $zip)" -Encoding ASCII
$sizeMb = [math]::Round((Get-Item -LiteralPath $zip).Length / 1MB, 2)
Write-Host "[package] $zip"
Write-Host "[package] $sizeMb MB"
Write-Host "[package] sha256 $hash"

$resolvedStage = (Resolve-Path -LiteralPath $stageRoot).Path
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
if ($resolvedStage.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase) -and
    (Split-Path -Leaf $resolvedStage) -like "psi-offline-*") {
    Remove-Item -LiteralPath $resolvedStage -Recurse -Force
}
