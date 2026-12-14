# ============================================================================
# AoV Poster Studio v2 — 1-Command Windows VPS Installer
# Chạy trong PowerShell (Run as Administrator):
#   powershell -ExecutionPolicy Bypass -File .\deploy\install-vps.ps1
# Tùy chọn:
#   -Port 8686           : Cổng chạy Node server
#   -PruneDev            : Gỡ devDependencies sau khi build để nhẹ ổ cứng VPS (~60% nhẹ hơn)
#   -SkipFirewall        : Không mở cổng trực tiếp (dùng khi đứng sau Caddy/Cloudflare Tunnel)
# ============================================================================
param(
    [int]$Port = 8686,
    [switch]$PruneDev,
    [switch]$SkipFirewall
)

$ErrorActionPreference = 'Stop'
$DeployDir = $PSScriptRoot
$Root = Split-Path $DeployDir -Parent
Set-Location $Root

$TaskName = 'AoV_Poster_Studio_v2'

Write-Host '==========================================================' -ForegroundColor Cyan
Write-Host ' AOV POSTER STUDIO V2 — WINDOWS VPS DEPLOYMENT INSTALLER' -ForegroundColor Cyan
Write-Host '==========================================================' -ForegroundColor Cyan

# 1. Check Node.js >= 22
if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
    throw 'Chưa cài Node.js! Chạy lệnh: winget install OpenJS.NodeJS.LTS'
}
$nodeVer = (& node.exe -v).Trim()
$major = [int]($nodeVer.TrimStart('v').Split('.')[0])
if ($major -lt 22) {
    throw "Cần Node.js >= 22.5.0 (hiện tại: $nodeVer)."
}
Write-Host "[1/6] Node.js runtime OK ($nodeVer)" -ForegroundColor Green

# 2. Check Windows Server WinRT OCR Language Pack
Write-Host '[2/6] Kiểm tra Windows Media OCR trên VPS Windows...'
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime -ErrorAction SilentlyContinue
    $null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
    $ocrEng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -eq $ocrEng) {
        Write-Host '      Đang kích hoạt gói OCR en-US cho Windows Server...' -ForegroundColor Yellow
        Add-WindowsCapability -Online -Name 'Language.OCR~~~en-US~0.0.1.0' -ErrorAction SilentlyContinue | Out-Null
    } else {
        Write-Host '      WinRT In-Memory OCR Engine sẵn sàng.' -ForegroundColor Green
    }
} catch {
    Write-Host '      [i] Bỏ qua kiểm tra OCR tự động (không đủ quyền hoặc đã bật sẵn).' -ForegroundColor Yellow
}

# 3. Setup .env
Write-Host '[3/6] Cấu hình .env...'
$envPath = Join-Path $Root '.env'
if (-not (Test-Path $envPath)) {
    @(
        "PORT=$Port",
        'DATA_DIR=./data',
        'LOG_DIR=./logs',
        'LOG_KEEP_DAYS=14',
        'TRUST_PROXY=0',
        'ALLOW_ADMIN_SELF_RESET=0',
        'UV_THREADPOOL_SIZE=8'
    ) | Set-Content -LiteralPath $envPath -Encoding UTF8
    Write-Host "      Đã tạo .env (PORT=$Port)" -ForegroundColor Green
} else {
    Write-Host '      Đã có .env — giữ nguyên cấu hình hiện tại.' -ForegroundColor Green
}

# 4. Install dependencies & Build Vue 3 Production SPA (nếu chưa có bản pre-built)
$indexHtml = Join-Path $Root 'public\index.html'
$frontendDir = Join-Path $Root 'frontend'
if (Test-Path $frontendDir) {
    Write-Host '[4/6] Cài đặt dependencies & Build giao diện Vue 3 Production...'
    & npm.cmd install
    if ($LASTEXITCODE -ne 0) { throw 'npm install thất bại.' }
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'npm run build thất bại.' }
    if ($PruneDev) {
        Write-Host '      Đang dọn gọn devDependencies (--omit=dev)...'
        & npm.cmd prune --omit=dev
    }
} elseif (Test-Path $indexHtml) {
    Write-Host '[4/6] Phát hiện gói Pre-built gọn nhẹ — chỉ cài 5 thư viện Backend (--omit=dev)...'
    & npm.cmd install --omit=dev
    if ($LASTEXITCODE -ne 0) { throw 'npm install --omit=dev thất bại.' }
} else {
    throw 'Không tìm thấy thư mục frontend/ hoặc bản build sẵn public/index.html!'
}

# 5. Firewall Rule
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($isAdmin -and (-not $SkipFirewall)) {
    Write-Host "[5/6] Mở cổng Firewall TCP $Port..."
    $ruleName = "AoV Poster Studio v2 (TCP $Port)"
    Remove-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow | Out-Null
} else {
    Write-Host '[5/6] Bỏ qua cấu hình Firewall (chưa chạy quyền Admin hoặc bật -SkipFirewall).' -ForegroundColor Yellow
}

# 6. Register Headless Auto-Start Task Scheduler Service
if ($isAdmin) {
    Write-Host "[6/6] Đăng ký dịch vụ chạy ngầm 24/7 ($TaskName)..."
    $watchdogPath = Join-Path $DeployDir 'watchdog.ps1'
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' `
        -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$watchdogPath`"" `
        -WorkingDirectory $Root
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $trigger.Delay = 'PT15S'
    $settings = New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
        -ExecutionTimeLimit ([TimeSpan]::Zero) `
        -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
        -MultipleInstances IgnoreNew
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Limited

    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
        -Principal $principal -Settings $settings -Force `
        -Description "AoV Poster Studio v2 Web Server ($Root)" | Out-Null

    Start-ScheduledTask -TaskName $TaskName
    Write-Host "[OK] Đã khởi chạy ngầm AoV Poster Studio v2 tại http://localhost:$Port" -ForegroundColor Green
} else {
    Write-Host '[6/6] Chưa chạy quyền Admin nên chưa đăng ký tự chạy khi bật VPS. Có thể chạy trực tiếp: .\deploy\manage-vps.ps1 start' -ForegroundColor Yellow
}
