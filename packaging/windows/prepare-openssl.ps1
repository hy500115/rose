param(
    [string]$OpenSslExe = "",
    [string]$OutputDirectory = (Join-Path $PSScriptRoot "cache\openssl")
)

$ErrorActionPreference = "Stop"
if (-not $OpenSslExe) {
    $candidates = @(
        "$env:ProgramFiles\Git\usr\bin\openssl.exe",
        "${env:ProgramFiles(x86)}\Git\usr\bin\openssl.exe",
        "C:\Program Files\OpenSSL-Win64\bin\openssl.exe"
    )
    $OpenSslExe = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $OpenSslExe -or -not (Test-Path -LiteralPath $OpenSslExe -PathType Leaf)) {
    throw "未找到 openssl.exe。请安装 Git for Windows，或通过 -OpenSslExe 指定可执行文件。"
}

$sourceDir = Split-Path -Parent $OpenSslExe
$version = (& $OpenSslExe version 2>$null | Select-Object -First 1)
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
Copy-Item -LiteralPath $OpenSslExe -Destination (Join-Path $OutputDirectory "openssl.exe") -Force

$dependencies = @(
    "msys-2.0.dll",
    "msys-ssl-3.dll",
    "msys-crypto-3.dll"
)
foreach ($dependency in $dependencies) {
    $source = Join-Path $sourceDir $dependency
    if (Test-Path -LiteralPath $source -PathType Leaf) {
        Copy-Item -LiteralPath $source -Destination (Join-Path $OutputDirectory $dependency) -Force
    }
}

$license = Join-Path (Split-Path -Parent (Split-Path -Parent $sourceDir)) `
    "share\licenses\libopenssl\LICENSE.txt"
if (Test-Path -LiteralPath $license) {
    Copy-Item -LiteralPath $license -Destination (Join-Path $OutputDirectory "LICENSE-openssl.txt") -Force
}

@{
    version = $version
    source = $OpenSslExe
    generated_at = (Get-Date).ToString("o")
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $OutputDirectory "runtime.json") -Encoding UTF8

Write-Host "[openssl] $version"
Write-Host "[openssl] $OutputDirectory"
