# AoV Poster Studio v2 — Production Watchdog Runner (Windows Server VPS)
param(
    [switch]$Once
)

$ErrorActionPreference = 'Continue'
$DeployDir = $PSScriptRoot
$Root = Split-Path $DeployDir -Parent
Set-Location $Root

$LogDir = Join-Path $Root 'logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$ConsoleLog = Join-Path $LogDir 'server.out.log'
$WatchdogLog = Join-Path $LogDir 'watchdog.log'
$StopFlag = Join-Path $LogDir '.stop_watchdog'

if (Test-Path $StopFlag) { Remove-Item $StopFlag -Force -ErrorAction SilentlyContinue }

$env:NODE_ENV = 'production'
if (-not $env:UV_THREADPOOL_SIZE) { $env:UV_THREADPOOL_SIZE = '8' }

function Write-WatchLog([string]$msg) {
    $ts = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    $line = "[$ts] $msg"
    Write-Host $line
    Add-Content -LiteralPath $WatchdogLog -Value $line -Encoding UTF8
}

function Rotate-LogIfNeeded([string]$path, [long]$maxBytes = 10485760) {
    if (Test-Path -LiteralPath $path) {
        $item = Get-Item -LiteralPath $path -ErrorAction SilentlyContinue
        if ($item -and $item.Length -gt $maxBytes) {
            Move-Item -LiteralPath $path -Destination "$path.old" -Force -ErrorAction SilentlyContinue
        }
    }
}

Write-WatchLog '=== AoV Poster Studio v2 Watchdog started (NODE_ENV=production, UV_THREADPOOL_SIZE=8) ==='

while ($true) {
    Rotate-LogIfNeeded $ConsoleLog
    Rotate-LogIfNeeded $WatchdogLog 5242880

    Write-WatchLog 'Starting Node.js server.js...'
    $proc = Start-Process -FilePath 'node.exe' `
        -ArgumentList @('--env-file-if-exists=.env', 'server.js') `
        -WorkingDirectory $Root `
        -NoNewWindow -PassThru `
        -RedirectStandardOutput $ConsoleLog `
        -RedirectStandardError (Join-Path $LogDir 'server.err.log')

    $proc.WaitForExit()
    $code = $proc.ExitCode

    if ($Once -or (Test-Path $StopFlag)) {
        Remove-Item $StopFlag -Force -ErrorAction SilentlyContinue
        Write-WatchLog "Watchdog stopped cleanly (exitCode=$code)."
        break
    }

    Write-WatchLog "Server exited unexpectedly (code=$code). Restarting in 3 seconds..."
    Start-Sleep -Seconds 3
}
