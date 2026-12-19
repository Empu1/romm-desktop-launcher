@echo off
setlocal
set "BOOTSTRAP=%~dp0scripts\start-launcher.ps1"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%BOOTSTRAP%" %*
if errorlevel 1 (
    echo Could not start RomM. See .romm-updates\update.log.
    pause
    exit /b 1
)
