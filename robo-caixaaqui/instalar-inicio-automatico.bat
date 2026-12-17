@echo off
rem Faz o robo abrir sozinho, sem janela, quando este usuario entra no Windows.
rem Cria um atalho para o iniciar-robo-oculto.vbs na pasta "Inicializar" do Windows.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$atalho = Join-Path ([Environment]::GetFolderPath('Startup')) 'Robo CAIXA Aqui.lnk';" ^
  "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($atalho);" ^
  "$s.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe';" ^
  "$s.Arguments = '\"' + (Join-Path (Get-Location) 'iniciar-robo-oculto.vbs') + '\"';" ^
  "$s.WorkingDirectory = (Get-Location).Path;" ^
  "$s.Save();" ^
  "Write-Host ('Pronto. Atalho criado em: ' + $atalho)"
echo.
echo Na proxima vez que entrar no Windows o robo abre sozinho, sem janela.
echo Para ver o que ele esta fazendo: ver-log-robo.bat. Para desligar: parar-robo.bat.
echo Para desfazer o inicio automatico, use remover-inicio-automatico.bat
pause
