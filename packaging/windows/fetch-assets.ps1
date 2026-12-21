param(
    [string]$CacheDirectory = (Join-Path $PSScriptRoot "cache"),
    [switch]$SkipModel,
    [switch]$SkipLlamaCpp
)

$ErrorActionPreference = "Stop"
$manifestPath = Join-Path $PSScriptRoot "runtime-assets.json"
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
New-Item -ItemType Directory -Force -Path $CacheDirectory | Out-Null

function Get-Asset {
    param([string]$Name, [object]$Asset)
    if (($Name -eq "qwen_model" -and $SkipModel) -or
        ($Name -eq "llama_cpp" -and $SkipLlamaCpp)) {
        Write-Host "[assets] skip $Name"
        return
    }
    if ($Asset.type -eq "git") {
        $source = Join-Path $PSScriptRoot "cache\sources\llama.cpp"
        if (-not (Test-Path -LiteralPath (Join-Path $source "CMakeLists.txt"))) {
            $parent = Split-Path -Parent $source
            New-Item -ItemType Directory -Force -Path $parent | Out-Null
            git clone --depth 1 --branch $Asset.version $Asset.repository $source
            if ($LASTEXITCODE -ne 0) { throw "llama.cpp 源码下载失败。" }
        }
        Write-Host "[assets] llama.cpp $($Asset.version) source ready"
        return
    }
    $target = Join-Path $CacheDirectory $Asset.file
    $valid = $false
    if (Test-Path -LiteralPath $target) {
        if ($Asset.sha256) {
            $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash.ToLowerInvariant()
            $valid = $hash -eq $Asset.sha256.ToLowerInvariant()
            if (-not $valid) {
                Write-Warning "[assets] 校验失败，重新下载 $Name"
                Remove-Item -LiteralPath $target -Force
            }
        } else {
            $valid = $true
        }
    }
    if (-not $valid) {
        Write-Host "[assets] 下载 $Name -> $target"
        $partial = "$target.part"
        if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force }
        Invoke-WebRequest -Uri $Asset.url -OutFile $partial -MaximumRedirection 10
        Move-Item -LiteralPath $partial -Destination $target -Force
    } else {
        Write-Host "[assets] 已缓存 $Name"
    }

    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash.ToLowerInvariant()
    if ($Asset.sha256) {
        if ($actual -ne $Asset.sha256.ToLowerInvariant()) {
            throw "$Name SHA-256 不匹配：期望 $($Asset.sha256)，实际 $actual"
        }
    } else {
        Write-Warning "[assets] $Name 尚未固定 SHA-256；实际值为 $actual，请写入 runtime-assets.json 后再发布。"
    }
}

Get-Asset "python" $manifest.assets.python
Get-Asset "llama_cpp" $manifest.assets.llama_cpp
Get-Asset "qwen_model" $manifest.assets.qwen_model
Get-Asset "wintl" $manifest.assets.wintl
