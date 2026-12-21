@echo off
setlocal

set "PSI_SOURCE_SCRIPT=%~dp0scripts\run-from-source.ps1"
if not exist "%PSI_SOURCE_SCRIPT%" (
  echo Missing scripts\run-from-source.ps1. Please pull the full repository again.
  pause
  exit /b 2
)

powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%PSI_SOURCE_SCRIPT%" %*
set "PSI_EXIT_CODE=%ERRORLEVEL%"
if not "%PSI_EXIT_CODE%"=="0" pause
exit /b %PSI_EXIT_CODE%
