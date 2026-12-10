@echo off
setlocal
set "TRACECRAFT_LAUNCH_ROOT=%~dp0"
set "ELECTRON_BIN=%TRACECRAFT_LAUNCH_ROOT%packages\desktop\node_modules\electron\dist\electron.exe"
set "ELECTRON_CMD=%TRACECRAFT_LAUNCH_ROOT%packages\desktop\node_modules\.bin\electron.cmd"

if exist "%ELECTRON_BIN%" (
  start "" /D "%TRACECRAFT_LAUNCH_ROOT%" "%ELECTRON_BIN%" packages\desktop\main.cjs
  exit /b 0
)

if exist "%ELECTRON_CMD%" (
  start "" /D "%TRACECRAFT_LAUNCH_ROOT%" /MIN cmd /c ""%ELECTRON_CMD%" packages\desktop\main.cjs"
  exit /b 0
)

set "PORT=4318"
set "URL=http://127.0.0.1:%PORT%"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$url = '%URL%/api/projects'; " ^
  "$up = $false; " ^
  "try { Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 1 | Out-Null; $up = $true } catch {} " ^
  "if (-not $up) { " ^
  "  $server = Start-Process -FilePath 'node' -ArgumentList @('--title=Tracecraft', 'packages\cli\dist\main.js', 'serve', '--port', '%PORT%') -WorkingDirectory $env:TRACECRAFT_LAUNCH_ROOT -WindowStyle Normal -PassThru -ErrorAction Stop; " ^
  "  for ($i = 0; $i -lt 30; $i++) { " ^
  "    if ($server.HasExited) { break } " ^
  "    Start-Sleep -Milliseconds 250; " ^
  "    try { Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 1 | Out-Null; $up = $true; break } catch {} " ^
  "  } " ^
  "} " ^
  "if (-not $up) { Write-Error 'Tracecraft did not start on port %PORT%.'; exit 1 } " ^
  "Start-Process '%URL%'"
if errorlevel 1 pause
endlocal
