@echo off
rem Mo trang dieu khien test (giong npm run start). Bam dup file nay, khong can mo terminal truoc.
cd /d "%~dp0"
where node >nul 2>nul || set "PATH=C:\laragon\bin\nodejs\node-v22;%PATH%"
node panel\server.js %*
if errorlevel 1 pause
