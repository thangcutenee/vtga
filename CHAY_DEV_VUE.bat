@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title AoV Studio v2 - Dev Mode (Vite Hot-Reload + API)

echo ==========================================================
echo  CHE DO CODE ^& SUA GIAO DIEN VUE 3 TRUC TIEP (HOT-RELOAD)
echo  - Backend API : http://localhost:8686
echo  - Vue 3 Vite  : http://localhost:5173 (tu cap nhat tuc thi)
echo ==========================================================

set "UV_THREADPOOL_SIZE=8"
start "AoV v2 API Server (:8686)" cmd /k "cd /d "%~dp0" && npm.cmd run dev:api"
timeout /t 2 /nobreak >nul
start "" "http://localhost:5173"
call npm.cmd run dev:web
