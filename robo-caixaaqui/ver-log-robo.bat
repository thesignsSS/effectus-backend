@echo off
title Log do Robo CAIXA Aqui
rem Mostra o que o robo esta fazendo. Fechar esta janela NAO desliga o robo.
cd /d "%~dp0"
if not exist logs\robo.log (
  echo Ainda nao ha log. O robo foi aberto com o iniciar-robo-oculto.vbs?
  pause
  exit /b
)
echo Fechar esta janela NAO desliga o robo. Para desligar: parar-robo.bat
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Content -Path 'logs\robo.log' -Tail 60 -Wait -Encoding UTF8"
