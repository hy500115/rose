param(
    [Parameter(Mandatory = $true)]
    [string]$PackageRoot,
    [switch]$RequireFull
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path -LiteralPath $PackageRoot).Path
$python = Join-Path $root "runtime\python\python.exe"
$launcher = Join-Path $root "PSI-Launcher.exe"
$app = Join-Path $root "app\server\app.py"

foreach ($required in @($python, $launcher, $app)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
        throw "离线包缺少文件：$required"
    }
}

if ($RequireFull) {
    $fullRequired = @(
        "runtime\llm\llama-server.exe",
        "runtime\models\qwen2.5-3b-instruct-q4_k_m.gguf",
        "runtime\backends\qin3\frontend.exe",
        "runtime\backends\gs\gs20.exe",
        "runtime\backends\mpspdz\emulate.x",
        "runtime\backends\mpspdz\compile.py",
        "runtime\backends\psi2p\alice.exe",
        "runtime\backends\volepsi\frontend.exe"
    )
    foreach ($relative in $fullRequired) {
        $path = Join-Path $root $relative
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
            throw "完整离线包缺少文件：$path"
        }
    }
}

$listener = [System.Net.Sockets.TcpListener]::new(
    [System.Net.IPAddress]::Loopback, 0)
$listener.Start()
$port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
$listener.Stop()

function Test-LocalPortFree([int]$Port) {
    $probe = [System.Net.Sockets.TcpListener]::new(
        [System.Net.IPAddress]::Loopback, $Port)
    try {
        $probe.Start()
        return $true
    } catch {
        return $false
    } finally {
        try { $probe.Stop() } catch { }
    }
}

function Find-Free-Local-Port([int]$Start, [int]$End) {
    for ($port = $Start; $port -lt $End; $port++) {
        if (Test-LocalPortFree $port) { return $port }
    }
    throw "未找到可用本地端口。"
}

$protocolBase = 0
for ($candidate = 1200; $candidate -lt 60000; $candidate += 120) {
    if ((Test-LocalPortFree ($candidate + 12)) -and
        (Test-LocalPortFree ($candidate + 13)) -and
        (Test-LocalPortFree ($candidate + 112)) -and
        (Test-LocalPortFree ($candidate + 113))) {
        $protocolBase = $candidate
        break
    }
}
if (-not $protocolBase) { throw "未找到可用的 Qin-3 端口组。" }

$llamaExe = Join-Path $root "runtime\llm\llama-server.exe"
$llamaModel = Join-Path $root "runtime\models\qwen2.5-3b-instruct-q4_k_m.gguf"
$llamaProcess = $null
$llamaPort = 0
if ((Test-Path -LiteralPath $llamaExe -PathType Leaf) -and
    (Test-Path -LiteralPath $llamaModel -PathType Leaf)) {
    $llamaPort = Find-Free-Local-Port 18080 19000
    $llamaOut = Join-Path $root "state\verify-llama.out.log"
    $llamaErr = Join-Path $root "state\verify-llama.err.log"
    $llamaProcess = Start-Process -FilePath $llamaExe `
        -ArgumentList @(
            "--host", "127.0.0.1", "--port", "$llamaPort",
            "-m", $llamaModel, "--ctx-size", "2048",
            "--threads", "4", "--parallel", "1", "--no-webui"
        ) `
        -WorkingDirectory (Split-Path -Parent $llamaExe) `
        -WindowStyle Hidden `
        -RedirectStandardOutput $llamaOut -RedirectStandardError $llamaErr `
        -PassThru
}

$stdout = Join-Path $root "state\verify-server.out.log"
$stderr = Join-Path $root "state\verify-server.err.log"
$old = @{
    PSI_OFFLINE = $env:PSI_OFFLINE
    PSI_REMOTE_DISABLE = $env:PSI_REMOTE_DISABLE
    PSI_AGENT_LLM_USE_CODEX_CONFIG = $env:PSI_AGENT_LLM_USE_CODEX_CONFIG
    PSI_PACKAGE_ROOT = $env:PSI_PACKAGE_ROOT
    PSI_OFFLINE_MANIFEST = $env:PSI_OFFLINE_MANIFEST
    PSI_AGENT_LLM_BASE_URL = $env:PSI_AGENT_LLM_BASE_URL
    PSI_AGENT_LLM_API_KEY = $env:PSI_AGENT_LLM_API_KEY
    PSI_AGENT_LLM_MODEL = $env:PSI_AGENT_LLM_MODEL
    PSI_AGENT_LLM_LOCAL = $env:PSI_AGENT_LLM_LOCAL
    OPENSSL_CONF = $env:OPENSSL_CONF
    PSI_OPENSSL = $env:PSI_OPENSSL
    PAPER_GS_BIN = $env:PAPER_GS_BIN
    PAPER_MP_SPDZ_DIR = $env:PAPER_MP_SPDZ_DIR
    PAPER_FCOUNT_PROTOCOL = $env:PAPER_FCOUNT_PROTOCOL
    PAPER_FCOUNT_DEMO = $env:PAPER_FCOUNT_DEMO
    PAPER_PSI_ALICE_BIN = $env:PAPER_PSI_ALICE_BIN
    PSI2P_ALICE_BIN = $env:PSI2P_ALICE_BIN
    PSI2P_VOLEPSI_BIN = $env:PSI2P_VOLEPSI_BIN
    PSI2P_TLS = $env:PSI2P_TLS
}

$env:PSI_OFFLINE = "1"
$env:PSI_REMOTE_DISABLE = "1"
$env:PSI_AGENT_LLM_USE_CODEX_CONFIG = "0"
$env:PSI_PACKAGE_ROOT = $root
$env:PSI_OFFLINE_MANIFEST = Join-Path $root "config\offline-manifest.json"
$opensslConfig = Join-Path $root "runtime\openssl\openssl.cnf"
if (Test-Path -LiteralPath $opensslConfig -PathType Leaf) {
    $env:OPENSSL_CONF = $opensslConfig
}
$bundledOpenSsl = Join-Path $root "runtime\openssl\openssl.exe"
if (Test-Path -LiteralPath $bundledOpenSsl -PathType Leaf) {
    $env:PSI_OPENSSL = $bundledOpenSsl
}
$gsExe = Join-Path $root "runtime\backends\gs\gs20.exe"
$mpcDir = Join-Path $root "runtime\backends\mpspdz"
$blazingExe = Join-Path $root "runtime\backends\psi2p\alice.exe"
$voleExe = Join-Path $root "runtime\backends\volepsi\frontend.exe"
if (Test-Path -LiteralPath $gsExe -PathType Leaf) { $env:PAPER_GS_BIN = $gsExe }
if (Test-Path -LiteralPath $mpcDir -PathType Container) {
    $env:PAPER_MP_SPDZ_DIR = $mpcDir
    $env:PAPER_FCOUNT_PROTOCOL = "emulate"
    $env:PAPER_FCOUNT_DEMO = "1"
}
if (Test-Path -LiteralPath $blazingExe -PathType Leaf) {
    $env:PAPER_PSI_ALICE_BIN = $blazingExe
    $env:PSI2P_ALICE_BIN = $blazingExe
}
if (Test-Path -LiteralPath $voleExe -PathType Leaf) {
    $env:PSI2P_VOLEPSI_BIN = $voleExe
}
$env:PSI2P_TLS = "1"
if ($llamaProcess) {
    $env:PSI_AGENT_LLM_BASE_URL = "http://127.0.0.1:$llamaPort/v1"
    $env:PSI_AGENT_LLM_API_KEY = "local-offline"
    $env:PSI_AGENT_LLM_MODEL = "qwen2.5-3b-instruct"
    $env:PSI_AGENT_LLM_LOCAL = "1"
}
$qin3 = Join-Path $root "runtime\backends\qin3\frontend.exe"
$savedQin3 = $env:MYPSI_BIN
$savedPatched = $env:MYPSI_PATCHED
$savedPortBase = $env:MYPSI_PORT_BASE
if (Test-Path -LiteralPath $qin3 -PathType Leaf) {
    $env:MYPSI_BIN = $qin3
    $env:MYPSI_PATCHED = "1"
    $env:MYPSI_PORT_BASE = "$protocolBase"
    $env:PATH = (Split-Path -Parent $qin3) + ";" + $env:PATH
}

$process = Start-Process -FilePath $python `
    -ArgumentList @("-u", "server/app.py", "--host", "127.0.0.1", "--port", "$port") `
    -WorkingDirectory (Join-Path $root "app") `
    -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr `
    -PassThru

try {
    $ready = $false
    for ($i = 0; $i -lt 80; $i++) {
        Start-Sleep -Milliseconds 250
        try {
            $health = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/health" -TimeoutSec 2
            if ($health.ok) { $ready = $true; break }
        } catch { }
    }
    if (-not $ready) {
        throw "离线服务未就绪；请检查 $stderr"
    }
    if (-not $health.offline.enabled) { throw "健康检查未开启离线模式。" }
    if ($health.offline.local_only -ne $true) { throw "健康检查未强制仅本地模式。" }
    if ($health.remote.configured) { throw "离线模式仍启用了远程后端。" }
    if ($health.local_llm.codex_config_enabled) { throw "离线模式仍会读取 Codex 凭据。" }

    $body = @{
        scenario = "med"
        n_log = 12
        threshold = 32
        common = 48
        parties = 2
        mode = "mock"
        security = "semi-honest"
    } | ConvertTo-Json
    $run = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/run" `
        -Method Post -ContentType "application/json" -Body $body -TimeoutSec 15
    if ($run.decision -ne "accept") { throw "模拟通过路径结果错误。" }

    $body2 = @{
        scenario = "med"
        n_log = 12
        threshold = 64
        common = 48
        parties = 2
        mode = "mock"
        security = "semi-honest"
    } | ConvertTo-Json
    $run2 = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/run" `
        -Method Post -ContentType "application/json" -Body $body2 -TimeoutSec 15
    if ($run2.decision -ne "reject") { throw "模拟拒绝路径结果错误。" }

    if (Test-Path -LiteralPath $qin3 -PathType Leaf) {
        $liveAcceptBody = @{
            scenario = "med"
            n_log = 10
            threshold = 8
            common = 12
            parties = 3
            mode = "live"
            security = "semi-honest"
        } | ConvertTo-Json
        $liveAccept = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/run" `
            -Method Post -ContentType "application/json" -Body $liveAcceptBody -TimeoutSec 120
        if ($liveAccept.decision -ne "accept" -or $liveAccept.metrics.total_s -le 0) {
            throw "Qin-3 真实通过路径失败。"
        }

        $liveRejectBody = @{
            scenario = "med"
            n_log = 10
            threshold = 16
            common = 12
            parties = 3
            mode = "live"
            security = "semi-honest"
        } | ConvertTo-Json
        $liveReject = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/run" `
            -Method Post -ContentType "application/json" -Body $liveRejectBody -TimeoutSec 120
        if ($liveReject.decision -ne "reject") {
            throw "Qin-3 真实拒绝路径失败。"
        }
        Write-Host "[verify] Qin-3 原生后端通过真实三方通过/拒绝路径。"
    }

    if ($RequireFull) {
        $paperStatus = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/paper-path" -TimeoutSec 30
        foreach ($stage in $paperStatus.stages) {
            if ($stage.status -in @("unavailable", "not_integrated")) {
                throw "论文路径阶段未就绪：$($stage.id) -> $($stage.status)"
            }
        }

        $gsBench = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/paper-bench" -TimeoutSec 240
        if (-not $gsBench.available -or [double]$gsBench.gs_s -le 0 -or
            [int]$gsBench.n -ne 1048576 -or [int]$gsBench.rounds -ne 8000) {
            throw "GS 完整论文基准未通过：$($gsBench | ConvertTo-Json -Compress)"
        }
        Write-Host "[verify] GS 论文基准 N=1048576 / 8000 轮通过：$($gsBench.gs_s)s"

        $fBody = @{
            stage = "fcount"
            n = 64
            rounds = 11
            target = 10
            max_set = 8
        } | ConvertTo-Json
        $fRun = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/paper-path/run" `
            -Method Post -ContentType "application/json" -Body $fBody -TimeoutSec 180
        $fStage = @($fRun.stages | Where-Object { $_.id -eq "fcount" })[0]
        if (-not $fStage -or $fStage.status -ne "measured" -or -not $fStage.compare) {
            throw "MP-SPDZ F-count 实测未通过：$($fRun | ConvertTo-Json -Depth 8 -Compress)"
        }
        Write-Host "[verify] MP-SPDZ F-count（官方变长桶电路）实测通过：$($fStage.local_s)s"

        $fDemoBody = @{ stage = "fcount" } | ConvertTo-Json
        $fDemoRun = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/paper-path/run" `
            -Method Post -ContentType "application/json" -Body $fDemoBody -TimeoutSec 180
        $fDemoStage = @($fDemoRun.stages | Where-Object { $_.id -eq "fcount" })[0]
        if (-not $fDemoStage -or $fDemoStage.status -ne "measured" -or
            [int]$fDemoStage.n -ne 64 -or [int]$fDemoStage.rounds -ne 11) {
            throw "MP-SPDZ F-count 一次性演示规模保护未生效：$($fDemoRun | ConvertTo-Json -Depth 8 -Compress)"
        }
        Write-Host "[verify] MP-SPDZ F-count 一键运行默认使用交互式演示规模（64 / 11 轮）。"

        $pBody = @{ stage = "psi"; n = 128; threads = 4 } | ConvertTo-Json
        $pRun = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/paper-path/run" `
            -Method Post -ContentType "application/json" -Body $pBody -TimeoutSec 180
        $pStage = @($pRun.stages | Where-Object { $_.id -eq "psi" })[0]
        if (-not $pStage -or $pStage.status -ne "measured" -or
            [int]$pStage.intersection -ne 64 -or -not $pStage.matches_expected) {
            throw "BlazingFastPSI 实测未通过：$($pRun | ConvertTo-Json -Depth 8 -Compress)"
        }
        Write-Host "[verify] BlazingFastPSI 实测通过：交集 $($pStage.intersection)，$($pStage.local_s)s"

        foreach ($engine in @("volepsi", "blazingfast")) {
            $sBody = @{
                rounds = 1
                size = 64
                threads = 1
                engine = $engine
            } | ConvertTo-Json
            $self = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/psi2p/selftest" `
                -Method Post -ContentType "application/json" -Body $sBody -TimeoutSec 180
            if (-not $self.ok -or $self.engine -ne $engine -or [int]$self.passed -ne 1) {
                throw "$engine Demo 自检未通过：$($self | ConvertTo-Json -Depth 8 -Compress)"
            }
            Write-Host "[verify] $engine Demo 路径实测通过。"
        }

        $transport = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/psi2p" -TimeoutSec 30
        if (-not $transport.tls.enabled) {
            throw "随包 OpenSSL 未能生成两方 TLS 身份：$($transport.tls.reason)"
        }
        Write-Host "[verify] 两方传输 TLS 证书生成正常。"
    }

    if ($health.local_llm.configured) {
        if ($health.local_llm.source -ne "bundled-local" -or
            $health.local_llm.base_url -notmatch '^http://(127\.0\.0\.1|localhost):') {
            throw "本地模型地址或来源不符合离线策略。"
        }
        if ($llamaProcess) {
            $llamaReady = $false
            for ($i = 0; $i -lt 160; $i++) {
                try {
                    $probe = Invoke-WebRequest -Uri "http://127.0.0.1:$llamaPort/health" `
                        -TimeoutSec 2
                    if ($probe.StatusCode -eq 200) { $llamaReady = $true; break }
                } catch { }
                Start-Sleep -Milliseconds 250
            }
            if (-not $llamaReady) { throw "本地 llama-server 在 40 秒内未就绪。" }
            $chatBody = @{
                model = "qwen2.5-3b-instruct"
                messages = @(
                    @{ role = "system"; content = "你是离线演示助手，只回答简短事实。" },
                    @{ role = "user"; content = "隐私集合交集保护什么？一句话回答。" }
                )
                max_tokens = 48
                temperature = 0.1
            } | ConvertTo-Json -Depth 5
            $chat = Invoke-RestMethod -Uri "http://127.0.0.1:$llamaPort/v1/chat/completions" `
                -Method Post -ContentType "application/json" `
                -Headers @{ Authorization = "Bearer local-offline" } `
                -Body $chatBody -TimeoutSec 120
            if (-not $chat.choices[0].message.content) {
                throw "本地模型没有返回问答内容。"
            }
            Write-Host "[verify] 本地模型完成一次真实 CPU 问答。"
        }
        Write-Host "[verify] 本地模型已配置为回环地址。"
    }

    Write-Host "[verify] 页面、离线边界和模拟通过/拒绝路径正常。"
    Write-Host "[verify] Qin-3: $($health.backend.exists)"
    Write-Host "[verify] 本地模型: $($health.local_llm.configured)"
} finally {
    try {
        if ($llamaProcess -and -not $llamaProcess.HasExited) {
            Stop-Process -Id $llamaProcess.Id -Force
        }
    } catch { }
    try {
        if ($process -and -not $process.HasExited) {
            Stop-Process -Id $process.Id -Force
        }
    } catch { }
    foreach ($name in $old.Keys) {
        Set-Item -Path "Env:$name" -Value $old[$name] -ErrorAction SilentlyContinue
    }
    $env:MYPSI_BIN = $savedQin3
    $env:MYPSI_PATCHED = $savedPatched
    $env:MYPSI_PORT_BASE = $savedPortBase
}
