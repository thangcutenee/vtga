@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title AoV Poster Studio v2 (Vue 3 + High-Perf Node.js)

echo ==========================================================
echo  AOV POSTER STUDIO V2 - KHOI DONG NHANH TREN MAY LOCAL
echo ==========================================================

where node >nul 2>nul
if errorlevel 1 (
    echo [!] May chua cai Node.js! Vui long tai ban LTS ^(Node.js 22+^) tai: https://nodejs.org
    pause
    exit /b 1
)

if not exist ".env" (
    if exist ".env.example" (
        copy /y ".env.example" ".env" >nul
        echo [+] Da tao file cau hinh mac dinh .env
    )
)

if not exist "node_modules\express" (
    echo [1/2] Lan dau chay tren may nay - dang tu dong tai thu vien Node.js...
    call npm.cmd install
    if errorlevel 1 (
        echo [!] Cai dat thu vien that bai! Kiem tra ket noi mang va Node.js 22+.
        pause
        exit /b 1
    )
)

set "NEED_BUILD=0"
if not exist "public\index.html" set "NEED_BUILD=1"
if "%NEED_BUILD%"=="0" (
    node -e "const fs=require('fs'),p=require('path');const t=fs.statSync('public/index.html').mtimeMs;const walk=(d)=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const fp=p.join(d,e.name);if(e.isDirectory()){if(walk(fp))return true;}else if(fs.statSync(fp).mtimeMs>t)return true;}return false;};process.exit(walk('frontend/src')?1:0);" >nul 2>nul
    if errorlevel 1 set "NEED_BUILD=1"
)
if "%NEED_BUILD%"=="1" (
    echo [2/2] Phat hien giao dien Vue 3 co cap nhat - dang build lai public\...
    call npm.cmd run build
    if errorlevel 1 (
        echo [!] Build giao dien Vue 3 that bai!
        pause
        exit /b 1
    )
)

set "PORT=8686"
if exist ".env" (
    for /f "usebackq tokens=1,2 delims==" %%A in (".env") do (
        if /i "%%A"=="PORT" set "PORT=%%B"
    )
)

netstat -ano | findstr /r /c:":%PORT% .*LISTENING" >nul
if not errorlevel 1 (
    echo [i] Cong %PORT% dang duoc su dung - chuyen tam sang cong 8688!
    set "PORT=8688"
)

set "UV_THREADPOOL_SIZE=8"
echo.
echo  -^> Mo trinh duyet tai: http://localhost:%PORT%
echo  -^> Lan dau mo web, tai khoan dau tien ban dang ky se tu dong la ADMIN.
echo  -^> Nhan Ctrl+C hoac dong cua so nay de tat server.
echo ==========================================================
start "" "http://localhost:%PORT%"
node --env-file-if-exists=.env server.js
pause
