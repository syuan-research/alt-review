@echo off
setlocal
set "TRACECRAFT_LAUNCH_ROOT=%~dp0"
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
  "$edge = @(Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'; Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe') | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1; " ^
  "$chrome = @(Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'; Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'; Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe') | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1; " ^
  "if ($edge) { Start-Process -FilePath $edge -ArgumentList '--app=%URL%' } " ^
  "elseif ($chrome) { Start-Process -FilePath $chrome -ArgumentList '--app=%URL%' } " ^
  "else { Start-Process '%URL%' }"
if errorlevel 1 pause
endlocal
