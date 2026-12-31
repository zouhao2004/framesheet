@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Please install Node.js 20+ from https://nodejs.org/
  pause
  exit /b 1
)

if not exist "server\node_modules\sharp" (
  echo First run: installing server dependencies, please wait...
  pushd server
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    popd
    echo [ERROR] npm install failed. Please check network and try again.
    pause
    exit /b 1
  )
  popd
)

echo Starting FrameSheet server...
echo Browser will open automatically. Close this window to stop the server.
node "server\scripts\start-app.mjs"
if errorlevel 1 (
  echo.
  echo Server exited with error. See messages above.
  pause
)
endlocal
