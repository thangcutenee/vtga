# ============================================================================
# AoV Poster Studio v2 — Windows VPS Operations & Slim Pack CLI
# Cách dùng:
#   .\deploy\manage-vps.ps1 status   # Xem trạng thái, RAM tiêu thụ, Health check
#   .\deploy\manage-vps.ps1 start    # Chạy ngầm server
#   .\deploy\manage-vps.ps1 stop     # Dừng server an toàn
#   .\deploy\manage-vps.ps1 restart  # Khởi động lại không gián đoạn
#   .\deploy\manage-vps.ps1 update   # Build lại Vue 3 & khởi động lại
#   .\deploy\manage-vps.ps1 pack     # Đóng gói bản Deploy siêu nhẹ (~2MB .zip) mang lên VPS!
# ============================================================================
param(
    [ValidateSet('status', 'start', 'stop', 'restart', 'update', 'pack')]
    [string]$Command = 'status'
)

$ErrorActionPreference = 'Stop'
$DeployDir = $PSScriptRoot
$Root = Split-Path $DeployDir -Parent
Set-Location $Root

$TaskName = 'AoV_Poster_Studio_v2'
$LogDir = Join-Path $Root 'logs'
$StopFlag = Join-Path $LogDir '.stop_watchdog'

function Get-ConfiguredPort {
    $p = 8686
    $ef = Join-Path $Root '.env'
    if (Test-Path $ef) {
        foreach ($ln in Get-Content $ef) {
            if ($ln -match '^\s*PORT\s*=\s*(\d+)\s*$') { $p = [int]$Matches[1] }
        }
    }
    return $p
}

function Get-ServerProcess([int]$port) {
    $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn -and $conn.OwningProcess) {
        return Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
    }
    return $null
}

$port = Get-ConfiguredPort

switch ($Command) {
    'status' {
        $proc = Get-ServerProcess $port
        if ($proc) {
            $ramMb = [math]::Round($proc.WorkingSet64 / 1MB, 1)
            Write-Host "Trạng thái : ĐANG CHẠY (PID=$($proc.Id), RAM=${ramMb} MB, Port=$port)" -ForegroundColor Green
            try {
                $health = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/health" -TimeoutSec 3
                Write-Host "Health API : ok=$($health.ok), status=$($health.status)" -ForegroundColor Green
            } catch {
                Write-Host 'Health API : Không phản hồi' -ForegroundColor Yellow
            }
        } else {
            Write-Host "Trạng thái : ĐÃ DỪNG (cổng $port trống)" -ForegroundColor Yellow
        }
    }

    'stop' {
        New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
        Set-Content -LiteralPath $StopFlag -Value '1' -Encoding ASCII
        $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        if ($task -and $task.State -eq 'Running') {
            Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        }
        $proc = Get-ServerProcess $port
        if ($proc) {
            Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
            Start-Sleep -Seconds 1
        }
        Write-Host "[OK] Đã dừng server tại cổng $port." -ForegroundColor Green
    }

    'start' {
        if (Get-ServerProcess $port) {
            Write-Host "[i] Server đã đang chạy tại cổng $port." -ForegroundColor Yellow
            break
        }
        if (Test-Path $StopFlag) { Remove-Item $StopFlag -Force -ErrorAction SilentlyContinue }
        $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        if ($task) {
            Start-ScheduledTask -TaskName $TaskName
        } else {
            $wd = Join-Path $DeployDir 'watchdog.ps1'
            Start-Process -FilePath 'powershell.exe' `
                -ArgumentList @('-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', "`"$wd`"") `
                -WorkingDirectory $Root
        }
        Start-Sleep -Seconds 2
        & $PSCommandPath status
    }

    'restart' {
        & $PSCommandPath stop
        & $PSCommandPath start
    }

    'update' {
        if (Test-Path (Join-Path $Root 'frontend')) {
            Write-Host 'Đang build giao diện Vue 3 mới nhất...' -ForegroundColor Cyan
            & npm.cmd run build
            if ($LASTEXITCODE -ne 0) { throw 'Build thất bại!' }
        }
        & $PSCommandPath restart
    }

    'pack' {
        Write-Host '1. Build bản Production Vue 3 + Tailwind v4...' -ForegroundColor Cyan
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw 'Build thất bại!' }

        $outZip = Join-Path $Root 'aov-web-v2-deploy.zip'
        if (Test-Path $outZip) { Remove-Item $outZip -Force }

        $stage = Join-Path $env:TEMP ("aov_v2_pack_" + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Force -Path $stage | Out-Null
        try {
            Copy-Item -Path (Join-Path $Root 'server.js'), (Join-Path $Root 'package.json'), (Join-Path $Root 'package-lock.json'), (Join-Path $Root '.env.example'), (Join-Path $Root 'README.md') -Destination $stage -Force -ErrorAction SilentlyContinue
            Copy-Item -Path (Join-Path $Root 'src') -Destination (Join-Path $stage 'src') -Recurse -Force
            Copy-Item -Path (Join-Path $Root 'public') -Destination (Join-Path $stage 'public') -Recurse -Force
            Copy-Item -Path (Join-Path $Root 'deploy') -Destination (Join-Path $stage 'deploy') -Recurse -Force
            New-Item -ItemType Directory -Force -Path (Join-Path $stage 'tools') | Out-Null
            Copy-Item -Path (Join-Path $Root 'tools\create-admin.js') -Destination (Join-Path $stage 'tools\create-admin.js') -Force -ErrorAction SilentlyContinue

            Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $outZip -CompressionLevel Optimal
            $sizeMb = [math]::Round((Get-Item $outZip).Length / 1MB, 2)
            Write-Host "[OK] Đã đóng gói bộ Deploy siêu nhẹ: $outZip ($sizeMb MB)" -ForegroundColor Green
            Write-Host '     Mang file này lên VPS Windows -> giải nén -> copy thư mục data/ vào -> chạy .\deploy\install-vps.ps1' -ForegroundColor Cyan
        } finally {
            Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}
