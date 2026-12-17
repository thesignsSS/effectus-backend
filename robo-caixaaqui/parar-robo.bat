@echo off
rem Desliga o robo (aberto com ou sem janela): o laco que reabre, o robo e o Chrome dele.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$pasta = (Get-Location).Path;" ^
  "$alvos = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and (($_.Name -eq 'cmd.exe' -and $_.CommandLine -like '*iniciar-robo.bat*') -or ($_.Name -eq 'node.exe' -and $_.CommandLine -like ('*' + $pasta + '*')) -or ($_.Name -eq 'chrome.exe' -and $_.CommandLine -like '*perfil-navegador*')) };" ^
  "if (-not $alvos) { Write-Host 'O robo nao estava rodando.' } else { $alvos | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Write-Host 'Pronto. Robo desligado.' }"
pause
