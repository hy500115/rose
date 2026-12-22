[CmdletBinding()]
param(
    [string]$RuntimeDirectory = ".psi-runtime",
    [string]$ArchivePath = "",
    [string]$ReleaseTag = "latest",
    [string]$BackendsDirectory = "",
    [int]$Port = 0,
    [switch]$NoBrowser,
    [switch]$NoLlm,
    [switch]$KeepArchive,
    [switch]$ForceExtract,
    [switch]$SmokeOnly
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path

function Resolve-LocalPath {
    param([string]$Value)
    if ([System.IO.Path]::IsPathRooted($Value)) {
        return [System.IO.Path]::GetFullPath($Value)
    }
    return [System.IO.Path]::GetFullPath((Join-Path $repoRoot $Value))
}

function Quote-Argument {
    param([string]$Value)
    if ($Value -match '[\s"]') {
        return '"' + ($Value -replace '"', '\"') + '"'
    }
    return $Value
}

function Format-Arguments {
    param([string[]]$Arguments)
    return (($Arguments | ForEach-Object { Quote-Argument $_ }) -join ' ')
}

function Get-ParentDirectory {
    param([string]$Path)
    if (-not $Path) { return "" }
    return (Split-Path -Parent $Path)
}

function Get-FreePort {
    $listener = [System.Net.Sockets.TcpListener]::new(
        [System.Net.IPAddress]::Loopback, 0)
    try {
        $listener.Start()
        return ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
    }
    finally {
        try { $listener.Stop() } catch { }
    }
}

function Test-PortFree {
    param([int]$Candidate)
    $listener = [System.Net.Sockets.TcpListener]::new(
        [System.Net.IPAddress]::Loopback, $Candidate)
    try {
        $listener.Start()
        return $true
    }
    catch {
        return $false
    }
    finally {
        try { $listener.Stop() } catch { }
    }
}

function Get-PreferredFreePort {
    param(
        [int]$Start,
        [int]$Span = 100,
        [int[]]$Exclude = @()
    )
    for ($candidate = $Start; $candidate -lt ($Start + $Span); $candidate++) {
        if ($Exclude -contains $candidate) { continue }
        if (Test-PortFree $candidate) { return $candidate }
    }
    return Get-FreePort
}

function Get-ProtocolBase {
    for ($candidate = 1200; $candidate -lt 50000; $candidate += 120) {
        if ((Test-PortFree ($candidate + 12)) -and
            (Test-PortFree ($candidate + 13)) -and
            (Test-PortFree ($candidate + 112)) -and
            (Test-PortFree ($candidate + 113))) {
            return $candidate
        }
    }
    throw "未找到可用的 Qin-3 端口组。"
}

function Get-ReleaseInfo {
    param([string]$Tag)
    [System.Net.ServicePointManager]::SecurityProtocol =
        [System.Net.SecurityProtocolType]::Tls12
    $apiRoot = "https://api.github.com/repos/lys-123-qwe/PTPSI/releases"
    $uri = if ($Tag -eq "latest") {
        "$apiRoot/latest"
    } else {
        "$apiRoot/tags/" + [uri]::EscapeDataString($Tag)
    }
    $headers = @{
        "User-Agent" = "PSI-Demo-Source-Runner"
        "Accept" = "application/vnd.github+json"
        "X-GitHub-Api-Version" = "2022-11-28"
        "Authorization" = "Bearer $env:GITHUB_TOKEN"
    }
    $release = Invoke-RestMethod -Uri $uri -Headers $headers -TimeoutSec 60
    $zipAsset = @($release.assets) |
        Where-Object {
            $_.name -match '^PSI-Demo-Windows-x64-Offline-.*\.zip$'
        } |
        Sort-Object updated_at -Descending |
        Select-Object -First 1
    if (-not $zipAsset) {
        throw "Release $($release.tag_name) 中没有 Windows 离线包 ZIP。"
    }
    $expectedSha = ""
    if ($zipAsset.digest -and $zipAsset.digest -match '^sha256:([0-9a-fA-F]{64})$') {
        $expectedSha = $Matches[1].ToLowerInvariant()
    }
    return [pscustomobject]@{
        Tag = $release.tag_name
        Name = $zipAsset.name
        Url = $zipAsset.browser_download_url
        Size = [int64]$zipAsset.size
        Sha256 = $expectedSha
    }
}

function Get-CurlExecutable {
    $command = Get-Command curl.exe -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    return ""
}

function Download-File {
    param(
        [string]$Url,
        [string]$Destination,
        [int64]$ExpectedSize = 0
    )
    $parent = Split-Path -Parent $Destination
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
    $partial = $Destination + ".partial"

    $curl = Get-CurlExecutable
    if ($curl) {
        $versionText = (& $curl --version 2>$null) -join "`n"
        $commonArgs = @(
            "--location", "--fail", "--http1.1",
            "--connect-timeout", "30",
            "--speed-limit", "1024", "--speed-time", "120",
            "--progress-bar", "--output", $partial
        )
        if ($versionText -match "Schannel") {
            $commonArgs = @("--ssl-no-revoke") + $commonArgs
        }
        $maxAttempts = 12
        for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
            $existing = 0L
            if (Test-Path -LiteralPath $partial -PathType Leaf) {
                $existing = (Get-Item -LiteralPath $partial).Length
            }
            if ($ExpectedSize -gt 0 -and $existing -gt $ExpectedSize) {
                Write-Warning "临时文件大于预期大小，重新开始下载。"
                Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue
                $existing = 0L
            }
            if ($ExpectedSize -gt 0 -and $existing -eq $ExpectedSize) {
                break
            }
            if ($existing -gt 0) {
                Write-Host ("[source] 断点续传：已有 {0:N1} MB / {1:N1} MB" -f
                    ($existing / 1MB), ($ExpectedSize / 1MB))
                $curlArgs = $commonArgs + @("--continue-at", "-", $Url)
            }
            else {
                Write-Host "[source] 开始下载运行时（第 $attempt/$maxAttempts 次尝试）..."
                $curlArgs = $commonArgs + @($Url)
            }
            & $curl @curlArgs
            $code = $LASTEXITCODE
            if ($code -eq 0) {
                break
            }
            if ($code -eq 33 -and $existing -gt 0) {
                Write-Warning "服务器不支持断点续传，清理临时文件后重试。"
                Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue
            }
            if ($attempt -eq $maxAttempts) {
                throw "下载运行时失败（curl 退出码 $code）。已保留部分文件 $partial；重新运行本脚本会自动续传。"
            }
            $delaySeconds = [Math]::Min(15, 2 + ($attempt * 2))
            Write-Warning "网络连接中断（curl 退出码 $code），$delaySeconds 秒后自动续传..."
            Start-Sleep -Seconds $delaySeconds
        }
        if (-not (Test-Path -LiteralPath $partial -PathType Leaf)) {
            throw "下载运行时失败：没有生成临时文件 $partial"
        }
    }
    else {
        [System.Net.ServicePointManager]::SecurityProtocol =
            [System.Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $Url -OutFile $partial -UseBasicParsing
    }
    if ($ExpectedSize -gt 0) {
        $actualSize = (Get-Item -LiteralPath $partial).Length
        if ($actualSize -ne $ExpectedSize) {
            throw ("下载文件不完整：期望 {0} 字节，实际 {1} 字节。重新运行本脚本会继续下载。" -f
                $ExpectedSize, $actualSize)
        }
    }
    Move-Item -LiteralPath $partial -Destination $Destination -Force
}

function Read-ExpectedShaFromSidecar {
    param([string]$ArchiveFile)
    $sidecar = $ArchiveFile + ".sha256.txt"
    if (-not (Test-Path -LiteralPath $sidecar -PathType Leaf)) {
        return ""
    }
    $text = Get-Content -LiteralPath $sidecar -Raw -Encoding UTF8
    $match = [regex]::Match($text, '(?i)\b([0-9a-f]{64})\b')
    if ($match.Success) { return $match.Groups[1].Value.ToLowerInvariant() }
    return ""
}

function Assert-ArchiveHash {
    param([string]$ArchiveFile, [string]$ExpectedSha)
    if (-not $ExpectedSha) { return }
    Write-Host "[source] 校验运行时压缩包 SHA-256..."
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $ArchiveFile).Hash.ToLowerInvariant()
    if ($actual -ne $ExpectedSha.ToLowerInvariant()) {
        throw "运行时压缩包 SHA-256 不匹配：期望 $ExpectedSha，实际 $actual"
    }
}

function Copy-ZipEntry {
    param(
        [System.IO.Compression.ZipArchiveEntry]$Entry,
        [string]$Destination
    )
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Destination) | Out-Null
    $input = $Entry.Open()
    $output = [System.IO.File]::Create($Destination)
    try {
        if ($Entry.Length -gt 100MB) {
            $buffer = New-Object byte[] 4194304
            [int64]$written = 0
            [int64]$nextReport = 256MB
            while (($read = $input.Read($buffer, 0, $buffer.Length)) -gt 0) {
                $output.Write($buffer, 0, $read)
                $written += $read
                if ($written -ge $nextReport) {
                    $percent = [math]::Round(($written / [double]$Entry.Length) * 100, 0)
                    Write-Host ("[source] 解压 {0}：{1}%（{2:N0} MB）" -f
                        $Entry.Name, $percent, ($written / 1MB))
                    $nextReport += 256MB
                }
            }
        }
        else {
            $input.CopyTo($output)
        }
    }
    finally {
        $output.Dispose()
        $input.Dispose()
    }
}

function Extract-Runtime {
    param(
        [string]$ArchiveFile,
        [string]$DestinationRoot
    )
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $destinationFull = [System.IO.Path]::GetFullPath($DestinationRoot)
    New-Item -ItemType Directory -Force -Path $destinationFull | Out-Null
    Write-Host "[source] 提取便携运行时到 $destinationFull（不会覆盖 demo 源码）..."
    $archive = [System.IO.Compression.ZipFile]::OpenRead($ArchiveFile)
    try {
        $basePrefix = ""
        $firstEntry = $archive.Entries | Select-Object -First 1
        if ($firstEntry -and $firstEntry.FullName.StartsWith("PSI-Demo-Offline/")) {
            $basePrefix = "PSI-Demo-Offline/"
        }
        foreach ($entry in $archive.Entries) {
            $name = $entry.FullName.Replace('\', '/')
            if ($basePrefix -and $name.StartsWith($basePrefix)) {
                $name = $name.Substring($basePrefix.Length)
            }
            if (-not (
                $name.StartsWith("runtime/") -or
                $name.StartsWith("config/") -or
                $name.StartsWith("licenses/")
            )) {
                continue
            }
            if ($name -match '(^|/)\.\.(/|$)') {
                throw "运行时压缩包包含不安全路径：$name"
            }
            $relative = $name.Replace('/', [System.IO.Path]::DirectorySeparatorChar)
            $target = [System.IO.Path]::GetFullPath(
                (Join-Path $destinationFull $relative))
            $prefix = $destinationFull.TrimEnd('\') + '\'
            if (-not $target.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                throw "运行时压缩包目标越界：$name"
            }
            if ($name.EndsWith("/")) {
                New-Item -ItemType Directory -Force -Path $target | Out-Null
                continue
            }
            Copy-ZipEntry -Entry $entry -Destination $target
        }
    }
    finally {
        $archive.Dispose()
    }
}

function Resolve-BackendFile {
    param(
        [string]$RelativePath,
        [string]$LocalRoot,
        [string]$CacheRoot
    )
    $candidates = @()
    if ($LocalRoot) {
        $candidates += (Join-Path $LocalRoot $RelativePath)
    }
    $candidates += (Join-Path $CacheRoot $RelativePath)
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
    }
    return ""
}

function Resolve-MpcDirectory {
    param([string]$LocalRoot, [string]$CacheRoot)
    $candidates = @()
    if ($LocalRoot) { $candidates += (Join-Path $LocalRoot "mpspdz") }
    $candidates += (Join-Path $CacheRoot "mpspdz")
    foreach ($candidate in $candidates) {
        if ((Test-Path -LiteralPath (Join-Path $candidate "compile.py") -PathType Leaf) -and
            (Test-Path -LiteralPath (Join-Path $candidate "emulate.x") -PathType Leaf)) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
    }
    return ""
}

function Stop-ProcessTree {
    param([int]$ProcessId)
    if ($ProcessId -le 0) { return }
    try {
        $children = @(Get-CimInstance Win32_Process `
            -Filter "ParentProcessId = $ProcessId" -ErrorAction SilentlyContinue)
    }
    catch {
        $children = @()
    }
    foreach ($child in $children) {
        Stop-ProcessTree -ProcessId ([int]$child.ProcessId)
    }
    Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
}

function Start-SourceServer {
    param(
        [string]$ServiceName,
        [int]$ServerPort,
        [string]$OutFile,
        [string]$ErrFile
    )
    return Start-Process -FilePath $python `
        -ArgumentList @(
            "-u", "server/app.py",
            "--host", "127.0.0.1",
            "--port", [string]$ServerPort
        ) `
        -WorkingDirectory (Join-Path $repoRoot "demo") `
        -WindowStyle Hidden `
        -RedirectStandardOutput $OutFile `
        -RedirectStandardError $ErrFile `
        -PassThru
}

function Wait-SourceServer {
    param(
        [string]$ServiceName,
        [string]$HealthUrl,
        [System.Diagnostics.Process]$ServerProcess,
        [string]$ErrorLog
    )
    for ($attempt = 0; $attempt -lt 120; $attempt++) {
        if ($ServerProcess.HasExited) { break }
        try {
            $health = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 2
            if ($health.ok) { return }
        }
        catch { }
        Start-Sleep -Milliseconds 250
    }
    $tail = ""
    if (Test-Path -LiteralPath $ErrorLog) {
        $tail = (Get-Content -LiteralPath $ErrorLog -Tail 30 -ErrorAction SilentlyContinue) -join "`n"
    }
    throw "$ServiceName 未在 30 秒内就绪。`n$tail"
}

function Start-SourceProcessWithNodeIdentity {
    param(
        [string]$ServiceName,
        [int]$ServerPort,
        [string]$OutFile,
        [string]$ErrFile,
        [string]$NodeName,
        [string]$TlsDirectory,
        [string]$StageDirectory
    )
    $overrides = @{
        PSI_NODE_NAME = $NodeName
        PSI2P_TLS_DIR = $TlsDirectory
        PSI2P_STAGE_DIR = $StageDirectory
    }
    $saved = @{}
    foreach ($key in $overrides.Keys) {
        $saved[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
        [Environment]::SetEnvironmentVariable($key, $overrides[$key], "Process")
    }
    try {
        New-Item -ItemType Directory -Force -Path $TlsDirectory, $StageDirectory | Out-Null
        return Start-SourceServer -ServiceName $ServiceName -ServerPort $ServerPort `
            -OutFile $OutFile -ErrFile $ErrFile
    }
    finally {
        foreach ($key in $overrides.Keys) {
            [Environment]::SetEnvironmentVariable($key, $saved[$key], "Process")
        }
    }
}

$runtimeFull = Resolve-LocalPath $RuntimeDirectory
$runtimeRoot = Join-Path $runtimeFull "runtime"
$python = Join-Path $runtimeRoot "python\python.exe"
$cacheDir = Join-Path $runtimeFull "cache"
$stateDir = Join-Path $runtimeFull "state"
New-Item -ItemType Directory -Force -Path $runtimeFull, $cacheDir, $stateDir | Out-Null

if ($ForceExtract -or -not (Test-Path -LiteralPath $python -PathType Leaf)) {
    $archiveFile = ""
    $downloadedArchive = $false
    $expectedSha = ""
    if ($ArchivePath) {
        $archiveFile = Resolve-LocalPath $ArchivePath
        if (-not (Test-Path -LiteralPath $archiveFile -PathType Leaf)) {
            throw "找不到本地运行时压缩包：$archiveFile"
        }
        $expectedSha = Read-ExpectedShaFromSidecar $archiveFile
    }
    else {
        Write-Host "[source] 首次运行需要获取便携运行时和模型（约 2.0 GB，仅下载一次）。"
        $release = Get-ReleaseInfo -Tag $ReleaseTag
        Write-Host "[source] 使用 Release $($release.Tag)：$($release.Name)"
        $archiveFile = Join-Path $cacheDir $release.Name
        $expectedSha = $release.Sha256
        if (-not (Test-Path -LiteralPath $archiveFile -PathType Leaf)) {
            Download-File -Url $release.Url -Destination $archiveFile `
                -ExpectedSize $release.Size
            $downloadedArchive = $true
        }
    }
    Assert-ArchiveHash -ArchiveFile $archiveFile -ExpectedSha $expectedSha
    Extract-Runtime -ArchiveFile $archiveFile -DestinationRoot $runtimeFull
    if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
        throw "运行时解压完成，但仍缺少 $python"
    }
    if ($downloadedArchive -and -not $KeepArchive) {
        try { Remove-Item -LiteralPath $archiveFile -Force } catch { }
    }
}

if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
    throw "运行时无效，缺少便携 Python：$python"
}

$localBackends = ""
if ($BackendsDirectory) {
    $localBackends = Resolve-LocalPath $BackendsDirectory
    if (-not (Test-Path -LiteralPath $localBackends -PathType Container)) {
        throw "找不到后端目录：$localBackends"
    }
}
$cacheBackends = Join-Path $repoRoot "packaging\windows\cache\backends"
$runtimeBackends = Join-Path $runtimeRoot "backends"

$gsExe = Resolve-BackendFile "gs\gs20.exe" $localBackends $cacheBackends
if (-not $gsExe) {
    $gsExe = Resolve-BackendFile "gs\gs20.exe" "" $runtimeBackends
}
$qin3Exe = Resolve-BackendFile "qin3\frontend.exe" $localBackends $cacheBackends
if (-not $qin3Exe) {
    $qin3Exe = Resolve-BackendFile "qin3\frontend.exe" "" $runtimeBackends
}
$psi2pExe = Resolve-BackendFile "psi2p\alice.exe" $localBackends $cacheBackends
if (-not $psi2pExe) {
    $psi2pExe = Resolve-BackendFile "psi2p\alice.exe" "" $runtimeBackends
}
$voleExe = Resolve-BackendFile "volepsi\frontend.exe" $localBackends $cacheBackends
if (-not $voleExe) {
    $voleExe = Resolve-BackendFile "volepsi\frontend.exe" "" $runtimeBackends
}
$mpcDir = Resolve-MpcDirectory $localBackends $cacheBackends
if (-not $mpcDir) {
    $mpcDir = Resolve-MpcDirectory "" $runtimeBackends
}

$opensslExe = Join-Path $runtimeRoot "openssl\openssl.exe"
$opensslConf = Join-Path $runtimeRoot "openssl\openssl.cnf"
$posixBin = Join-Path $runtimeRoot "posix\bin"
$pathDirectories = @()
foreach ($directory in @(
    (Get-ParentDirectory $qin3Exe), (Get-ParentDirectory $gsExe),
    (Get-ParentDirectory $psi2pExe), (Get-ParentDirectory $voleExe),
    $mpcDir, $posixBin, (Get-ParentDirectory $opensslExe)
)) {
    if ($directory -and
        (Test-Path -LiteralPath $directory -PathType Container) -and
        ($pathDirectories -notcontains $directory)) {
        $pathDirectories += $directory
    }
}
if ($pathDirectories.Count -gt 0) {
    $env:PATH = ($pathDirectories -join ";") + ";" + $env:PATH
}

$env:PSI_OFFLINE = "1"
$env:PSI_REMOTE_DISABLE = "1"
$env:PSI_AGENT_LLM_USE_CODEX_CONFIG = "0"
$env:PSI_PACKAGE_ROOT = $runtimeFull
$env:PSI_OFFLINE_MANIFEST = Join-Path $runtimeFull "config\offline-manifest.json"
$env:PYTHONUNBUFFERED = "1"
$env:PYTHONIOENCODING = "utf-8"
$env:HOST = "127.0.0.1"

if ($opensslExe -and (Test-Path -LiteralPath $opensslExe -PathType Leaf)) {
    $env:PSI_OPENSSL = $opensslExe
}
if ($opensslConf -and (Test-Path -LiteralPath $opensslConf -PathType Leaf)) {
    $env:OPENSSL_CONF = $opensslConf
}
if ($gsExe) { $env:PAPER_GS_BIN = $gsExe }
if ($psi2pExe) {
    $env:PAPER_PSI_ALICE_BIN = $psi2pExe
    $env:PSI2P_ALICE_BIN = $psi2pExe
}
if ($voleExe) {
    $env:PSI2P_VOLEPSI_BIN = $voleExe
    $env:VOLEPSI_BIN = $voleExe
}
if ($mpcDir) {
    $env:PAPER_MP_SPDZ_DIR = $mpcDir
    $env:PSI_MP_SPDZ = $mpcDir
    $env:PAPER_FCOUNT_PROTOCOL = "emulate"
    $env:PAPER_FCOUNT_DEMO = "1"
    if (Test-Path -LiteralPath (Join-Path $mpcDir "semi2k-party.x") -PathType Leaf) {
        $env:P4_GS_PROTOCOL = "semi2k"
    }
    else {
        $env:P4_GS_PROTOCOL = "emulate"
    }
}
if ($qin3Exe) {
    $env:MYPSI_BIN = $qin3Exe
    $env:MYPSI_PATCHED = "1"
    $env:MYPSI_TIMEOUT = "300"
    $env:MYPSI_PORT_BASE = [string](Get-ProtocolBase)
}
$env:PSI2P_TLS = "1"

$llamaProcess = $null
$llamaExe = Join-Path $runtimeRoot "llm\llama-server.exe"
$modelFile = Join-Path $runtimeRoot "models\qwen2.5-3b-instruct-q4_k_m.gguf"
if (-not $NoLlm -and
    (Test-Path -LiteralPath $llamaExe -PathType Leaf) -and
    (Test-Path -LiteralPath $modelFile -PathType Leaf)) {
    try {
        $llmPort = Get-FreePort
        $threads = [Math]::Max(1, [Math]::Min(4, [Environment]::ProcessorCount - 1))
        $llamaArgs = @(
            "--host", "127.0.0.1",
            "--port", [string]$llmPort,
            "-m", $modelFile,
            "--ctx-size", "4096",
            "--threads", [string]$threads,
            "--parallel", "1",
            "--no-webui"
        )
        $llamaOut = Join-Path $stateDir "source-llama.out.log"
        $llamaErr = Join-Path $stateDir "source-llama.err.log"
        Write-Host "[source] 启动本地 Qwen 模型（首次加载约 10-30 秒）..."
        $llamaProcess = Start-Process -FilePath $llamaExe `
            -ArgumentList (Format-Arguments $llamaArgs) `
            -WorkingDirectory (Split-Path -Parent $llamaExe) `
            -WindowStyle Hidden `
            -RedirectStandardOutput $llamaOut `
            -RedirectStandardError $llamaErr `
            -PassThru
        $env:PSI_AGENT_LLM_BASE_URL = "http://127.0.0.1:$llmPort/v1"
        $env:PSI_AGENT_LLM_API_KEY = "local-offline"
        $env:PSI_AGENT_LLM_MODEL = "qwen2.5-3b-instruct"
        $env:PSI_AGENT_LLM_LOCAL = "1"
        $env:PSI_LOCAL_LLM_URL = "http://127.0.0.1:$llmPort/v1"
    }
    catch {
        Write-Warning "本地模型启动失败，其他功能仍可运行：$($_.Exception.Message)"
        $llamaProcess = $null
    }
}

$reservedPorts = @()
$webPort = 0
if ($Port -gt 0) {
    $webPort = $Port
    $reservedPorts += $webPort
}
$alicePort = Get-PreferredFreePort -Start 8787 -Span 80 -Exclude $reservedPorts
$reservedPorts += $alicePort
$bobPort = Get-PreferredFreePort -Start 8788 -Span 80 -Exclude $reservedPorts
$reservedPorts += $bobPort
if ($webPort -le 0) {
    $webPort = Get-PreferredFreePort -Start 8790 -Span 100 -Exclude $reservedPorts
}

$url = "http://127.0.0.1:$webPort/"
$aliceUrl = "http://127.0.0.1:$alicePort"
$bobUrl = "http://127.0.0.1:$bobPort"
$env:PSI2P_ALICE_URL = $aliceUrl
$env:PSI2P_BOB_URL = $bobUrl
$env:PSI2P_ALICE_ADVERTISE_HOST = "127.0.0.1"
$env:PSI2P_BOB_ADVERTISE_HOST = "127.0.0.1"
$env:PSI2P_RELAY_URL = $aliceUrl

$serverOut = Join-Path $stateDir "source-server.out.log"
$serverErr = Join-Path $stateDir "source-server.err.log"
$aliceOut = Join-Path $stateDir "source-alice.out.log"
$aliceErr = Join-Path $stateDir "source-alice.err.log"
$bobOut = Join-Path $stateDir "source-bob.out.log"
$bobErr = Join-Path $stateDir "source-bob.err.log"
$serverProcess = $null
$aliceProcess = $null
$bobProcess = $null

try {
    Write-Host "[source] 启动 P1 本地节点（$aliceUrl）..."
    $aliceProcess = Start-SourceProcessWithNodeIdentity `
        -ServiceName "P1" -ServerPort $alicePort `
        -OutFile $aliceOut -ErrFile $aliceErr `
        -NodeName "P1-医院甲" `
        -TlsDirectory (Join-Path $stateDir "tls-alice") `
        -StageDirectory (Join-Path $stateDir "stage-alice")
    Wait-SourceServer -ServiceName "P1 节点" `
        -HealthUrl ($aliceUrl + "/api/health") `
        -ServerProcess $aliceProcess -ErrorLog $aliceErr

    Write-Host "[source] 启动 P2 本地节点（$bobUrl）..."
    $bobProcess = Start-SourceProcessWithNodeIdentity `
        -ServiceName "P2" -ServerPort $bobPort `
        -OutFile $bobOut -ErrFile $bobErr `
        -NodeName "P2-医院乙" `
        -TlsDirectory (Join-Path $stateDir "tls-bob") `
        -StageDirectory (Join-Path $stateDir "stage-bob")
    Wait-SourceServer -ServiceName "P2 节点" `
        -HealthUrl ($bobUrl + "/api/health") `
        -ServerProcess $bobProcess -ErrorLog $bobErr

    Write-Host "[source] 启动演示控制台（$url）..."
    $serverProcess = Start-SourceProcessWithNodeIdentity `
        -ServiceName "Console" -ServerPort $webPort `
        -OutFile $serverOut -ErrFile $serverErr `
        -NodeName "PSI-Demo-Console" `
        -TlsDirectory (Join-Path $stateDir "tls-console") `
        -StageDirectory (Join-Path $stateDir "stage-console")
    Wait-SourceServer -ServiceName "演示控制台" `
        -HealthUrl ($url + "api/health") `
        -ServerProcess $serverProcess -ErrorLog $serverErr

    $cohortNodes = Invoke-RestMethod -Uri ($url + "api/cohort/nodes") -TimeoutSec 15
    if (-not $cohortNodes.nodes.alice.ok -or -not $cohortNodes.nodes.bob.ok) {
        $errors = @(
            "P1=$($cohortNodes.nodes.alice.error)",
            "P2=$($cohortNodes.nodes.bob.error)"
        ) -join "；"
        throw "P4 两方节点未全部就绪：$errors"
    }

    Write-Host ""
    Write-Host "[source] 源码 Demo 已启动"
    Write-Host "[source] 控制台页面：$url"
    Write-Host "[source] P1/医院甲节点：$aliceUrl"
    Write-Host "[source] P2/医院乙节点：$bobUrl"
    Write-Host "[source] 运行源码：$repoRoot\demo"
    Write-Host "[source] 修改 demo/web 后刷新页面；修改 demo/server 后重启本脚本。"
    Write-Host "[source] 修改 C++ 后运行对应 build-*.ps1，本脚本会优先使用 packaging\windows\cache\backends。"
    Write-Host "[source] 日志：$serverOut"
    Write-Host "[source] 按 Ctrl+C 或关闭窗口即可停止全部服务。"
    Write-Host ""

    if ($SmokeOnly) {
        Write-Host "[source] SmokeOnly 检查通过（控制台、P1、P2 节点均可达）。"
        return
    }

    if (-not $NoBrowser) {
        try {
            Start-Process -FilePath $url | Out-Null
        }
        catch {
            Write-Warning "无法自动打开浏览器，请手动访问 $url"
        }
    }

    while (-not $serverProcess.HasExited) {
        Start-Sleep -Milliseconds 500
    }
    $serverProcess.WaitForExit()
    if ($serverProcess.ExitCode -ne 0) {
        throw "源码服务意外退出（退出码 $($serverProcess.ExitCode)），请查看 $serverErr"
    }
}
finally {
    foreach ($process in @($serverProcess, $bobProcess, $aliceProcess)) {
        if ($process) {
            Stop-ProcessTree -ProcessId $process.Id
        }
    }
    if ($llamaProcess) {
        Stop-ProcessTree -ProcessId $llamaProcess.Id
    }
}
