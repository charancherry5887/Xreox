@echo off
setlocal
title PrintQR - Build Windows installer
cd /d "%~dp0"

echo ==================================================
echo   PrintQR Shop - build the Windows installer (.exe)
echo ==================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [X] Node.js is not installed.
  echo     Download the LTS version from https://nodejs.org , install it,
  echo     restart your computer, then double-click this file again.
  echo.
  pause
  exit /b 1
)
for /f "delims=" %%v in ('node -v') do set NODEVER=%%v
echo [OK] Node.js %NODEVER% found
echo.

echo Which server should the shop app connect to?
echo   - Testing on this PC: just press Enter (uses http://localhost:8080)
echo   - Live: type your address, e.g. https://print.yourdomain.com
echo.
set "SERVER=http://localhost:8080"
set /p "SERVER=Server address: "
if "%SERVER:~-1%"=="/" set "SERVER=%SERVER:~0,-1%"
> config.json echo {"serverUrl": "%SERVER%"}
echo [OK] Server address saved: %SERVER%
echo.

echo Installing build tools (first time takes a few minutes)...
call npm install
if errorlevel 1 goto failed
echo.

echo Building the installer...
set CSC_IDENTITY_AUTO_DISCOVERY=false
call npm run dist
if errorlevel 1 goto failed

echo.
echo ==================================================
echo   DONE!  Your installer is:
echo   %cd%\dist\PrintQR-Setup.exe
echo ==================================================
start "" "%cd%\dist"
pause
exit /b 0

:failed
echo.
echo [X] Build failed. Scroll up to see the error.
echo     If you see "Cannot create symbolic link": close this window,
echo     right-click build-exe.bat and choose "Run as administrator".
echo.
pause
exit /b 1
