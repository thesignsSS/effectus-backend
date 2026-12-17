@echo off
title Robo CAIXA Aqui
cd /d "%~dp0"

rem "oculto": aberto pelo iniciar-robo-oculto.vbs, sem janela. O que o robo
rem mostraria na janela vai para logs\robo.log (veja com ver-log-robo.bat).
set "OCULTO="
if /i "%~1"=="oculto" set "OCULTO=1"
if not exist logs mkdir logs

:inicio
rem Log grande demais (mais de 10 MB): guarda o anterior e comeca outro.
if defined OCULTO if exist logs\robo.log for %%F in (logs\robo.log) do if %%~zF GTR 10485760 move /y logs\robo.log logs\robo-anterior.log >nul

rem Instala (ou atualiza) as dependencias quando precisa.
rem Confere toda vez que o robo abre: a atualizacao automatica pode trazer dependencias novas.
if not exist node_modules goto instalar
fc /b package-lock.json node_modules\.package-lock-copia.json >nul 2>&1 || goto instalar
goto rodar

:instalar
echo Instalando dependencias...
if defined OCULTO (call npm install >> logs\robo.log 2>&1) else (call npm install)
copy /y package-lock.json node_modules\.package-lock-copia.json >nul

:rodar
rem Se o robo fechar (erro, queda de internet, janela do Chrome fechada ou
rem atualizacao automatica), ele abre de novo sozinho em 30 segundos.
if defined OCULTO (call npm start >> logs\robo.log 2>&1) else (call npm start)
if defined OCULTO (
  echo [%date% %time%] O robo fechou. Abrindo de novo em 30 segundos...>> logs\robo.log
) else (
  echo.
  echo [%date% %time%] O robo fechou. Abrindo de novo em 30 segundos...
  echo Para desligar de vez, feche esta janela.
)
ping -n 31 127.0.0.1 >nul
goto inicio
