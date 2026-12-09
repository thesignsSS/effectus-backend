@echo off
rem Faz o robo abrir sozinho quando este usuario entra no Windows.
rem Cria um atalho para o iniciar-robo.bat na pasta "Inicializar" do Windows.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$atalho = Join-Path ([Environment]::GetFolderPath('Startup')) 'Robo CAIXA Aqui.lnk';" ^
  "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($atalho);" ^
  "$s.TargetPath = Join-Path (Get-Location) 'iniciar-robo.bat';" ^
  "$s.WorkingDirectory = (Get-Location).Path;" ^
  "$s.WindowStyle = 7;" ^
  "$s.Save();" ^
  "Write-Host ('Pronto. Atalho criado em: ' + $atalho)"
echo.
echo Na proxima vez que entrar no Windows o robo abre sozinho.
echo Para desfazer, use remover-inicio-automatico.bat
pause
