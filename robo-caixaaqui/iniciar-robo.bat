@echo off
title Robo CAIXA Aqui
cd /d "%~dp0"

rem Instala (ou atualiza) as dependencias quando precisa.
if not exist node_modules goto instalar
fc /b package-lock.json node_modules\.package-lock-copia.json >nul 2>&1 || goto instalar
goto rodar

:instalar
echo Instalando dependencias...
call npm install
copy /y package-lock.json node_modules\.package-lock-copia.json >nul

:rodar
rem Se o robo fechar (erro, queda de internet, janela do Chrome fechada),
rem ele abre de novo sozinho em 30 segundos.
rem Para desligar de vez, feche esta janela preta.
call npm start
echo.
echo [%date% %time%] O robo fechou. Abrindo de novo em 30 segundos...
echo Para desligar de vez, feche esta janela.
timeout /t 30 /nobreak >nul
goto rodar
