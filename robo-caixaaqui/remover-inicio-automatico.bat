@echo off
rem Desfaz o instalar-inicio-automatico.bat: o robo para de abrir com o Windows.
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$atalho = Join-Path ([Environment]::GetFolderPath('Startup')) 'Robo CAIXA Aqui.lnk';" ^
  "if (Test-Path $atalho) { Remove-Item $atalho; Write-Host 'Pronto. O robo nao abre mais com o Windows.' } else { Write-Host 'O inicio automatico nao estava instalado.' }"
pause
