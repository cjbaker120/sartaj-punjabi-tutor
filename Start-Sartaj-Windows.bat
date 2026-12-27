@echo off
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Sartaj needs Node.js, and it is not installed on this computer yet.
  echo.
  echo Please install the LTS version from https://nodejs.org
  echo Then double-click Start-Sartaj-Windows.bat again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo Installing Sartaj. This can take a minute the first time.
  call npm install
  if errorlevel 1 (
    echo.
    echo The install did not finish. Check your internet connection and try again.
    echo.
    pause
    exit /b 1
  )
)

echo Starting Sartaj...
echo Keep this window open while you practice.
echo If the browser does not open, go to http://localhost:3000
echo.

start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:3000"
node server.js

echo.
echo Sartaj stopped.
pause
