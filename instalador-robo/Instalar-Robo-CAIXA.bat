@echo off
rem Instalador do robo CAIXA Aqui: dois cliques, uma vez so em cada computador.
rem Nao leva o robo dentro: baixa a versao mais nova do GitHub na hora.
chcp 65001 >nul
title Instalar Robo CAIXA Aqui
set "ROBO_INSTALADOR=%~f0"
set "ROBO_OPCOES=%*"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:ROBO_INSTALADOR,[Text.Encoding]::UTF8); & ([scriptblock]::Create($t.Substring($t.IndexOf('#'+'INICIO')))); exit $global:saida"
set "ROBO_SAIDA=%errorlevel%"
if not defined ROBO_OPCOES pause
exit /b %ROBO_SAIDA%

#INICIO
# Daqui para baixo e PowerShell (o .bat acima le este mesmo arquivo).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$global:saida = 1
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$repositorio = 'https://github.com/thesignsSS/effectus-backend.git'
$servidor = 'https://api.effectuscb.com/api'
$base = Join-Path $env:USERPROFILE 'effectus'

# "teste": monta tudo em outra pasta, sem instalar programas, sem atalho e sem ligar o robô.
$teste = $env:ROBO_OPCOES -eq 'teste'
if ($teste) {
  $base = $env:ROBO_TESTE_PASTA
  $servidor = $env:ROBO_TESTE_SERVIDOR
}

$clone = Join-Path $base 'effectus-backend'
$robo = Join-Path $base 'rafael-bot\robo-caixaaqui'

function Passo($texto) { Write-Host ''; Write-Host "> $texto" -ForegroundColor Cyan }
function Certo($texto) { Write-Host "  OK: $texto" -ForegroundColor Green }
function Parar($texto) { throw "PARAR:$texto" }

function Atualizar-Caminho {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

function Tem-Node {
  if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return $false }
  $versao = (& node.exe -v) -replace '^v', ''
  return [int]($versao.Split('.')[0]) -ge 22
}
function Tem-Git { return [bool](Get-Command git.exe -ErrorAction SilentlyContinue) }
function Tem-Chrome {
  foreach ($raiz in $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA) {
    if ($raiz -and (Test-Path (Join-Path $raiz 'Google\Chrome\Application\chrome.exe'))) { return $true }
  }
  return $false
}

function Executar($descricao, [scriptblock]$comando) {
  & $comando | Out-Host
  if ($LASTEXITCODE -ne 0) { Parar "Não consegui $descricao. Confira a internet e abra o instalador de novo." }
}

function Ler-Chave {
  $segura = Read-Host '  Cole a chave do robô e aperte Enter (ela não aparece)' -AsSecureString
  $ponteiro = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($segura)
  try { $texto = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ponteiro) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ponteiro) }
  return ($texto.Trim() -replace '^CAIXA_ROBOT_API_KEY\s*=\s*', '').Trim().Trim('"', "'")
}

# Só lê uma lista de municípios: não registra computador nem mexe no robô em uso.
function Conferir-Chave($chave) {
  try {
    $null = Invoke-WebRequest -UseBasicParsing -Method Post -Uri "$servidor/caixa-robot/laudo/cartorios/known" `
      -Headers @{ 'x-robot-key' = $chave } -ContentType 'application/json' -Body '{"uf":"CE"}' -TimeoutSec 60
    return 'certa'
  } catch {
    $resposta = $_.Exception.Response
    if ($resposta -and [int]$resposta.StatusCode -in 401, 403) { return 'errada' }
    return 'sem resposta'
  }
}

try {
  Write-Host ''
  Write-Host '  Instalador do robô CAIXA Aqui' -ForegroundColor White
  Write-Host '  Precisa ser feito uma vez só. Depois o robô se atualiza sozinho.'

  Passo '1 de 6: conferindo este computador'
  if (-not [Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Version.Build -lt 17763) {
    Parar 'O robô precisa do Windows 10 (atualizado) ou 11, de 64 bits.'
  }
  if (-not $teste) {
    $usuario = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if ($usuario.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
      Parar 'Abra o instalador com dois cliques, sem "Executar como administrador".'
    }
    $ligado = Get-CimInstance Win32_Process -Filter "Name='cmd.exe' OR Name='node.exe'" |
      Where-Object { $_.CommandLine -match 'iniciar-robo\.bat|robo-caixaaqui' }
    if ($ligado) { Parar 'O robô já está instalado e ligado neste computador. Não precisa instalar de novo: ele se atualiza sozinho.' }

    # Robô de outra pasta (instalado à mão): instalar aqui criaria um segundo.
    $atalho = Join-Path ([Environment]::GetFolderPath('Startup')) 'Robo CAIXA Aqui.lnk'
    if (Test-Path $atalho) {
      $destino = (New-Object -ComObject WScript.Shell).CreateShortcut($atalho).WorkingDirectory
      if ($destino -and $destino.TrimEnd('\') -ne $robo -and (Test-Path $destino)) {
        Parar "O robô já está instalado neste computador, em $destino. Para ligar, abra o iniciar-robo-oculto.vbs dessa pasta."
      }
    }
  }
  Certo 'computador pronto'

  Passo '2 de 6: programas necessários'
  $faltam = @()
  if (-not (Tem-Node)) { $faltam += @{ Nome = 'Node.js'; Id = 'OpenJS.NodeJS.LTS'; Site = 'https://nodejs.org' } }
  if (-not (Tem-Git)) { $faltam += @{ Nome = 'Git'; Id = 'Git.Git'; Site = 'https://git-scm.com' } }
  if (-not (Tem-Chrome)) { $faltam += @{ Nome = 'Google Chrome'; Id = 'Google.Chrome'; Site = 'https://www.google.com/chrome' } }
  if ($faltam.Count -gt 0) {
    $nomes = ($faltam | ForEach-Object { $_.Nome }) -join ', '
    $sites = ($faltam | ForEach-Object { "$($_.Nome): $($_.Site)" }) -join '; '
    if ($teste) { Parar "Faltam programas: $nomes" }
    if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) {
      Parar "Instale antes e abra este instalador de novo. $sites"
    }
    Write-Host "  Falta instalar: $nomes."
    Write-Host '  O Windows pode pedir autorização. Ao continuar, você aceita os termos de uso desses programas.'
    if ((Read-Host '  Instalar agora? (S/N)') -notmatch '^\s*s') { Parar 'Instalação cancelada. Nada foi instalado.' }
    foreach ($programa in $faltam) {
      Write-Host "  Instalando $($programa.Nome)..."
      & winget.exe install --id $programa.Id --exact --source winget --silent --accept-package-agreements --accept-source-agreements | Out-Host
    }
    Atualizar-Caminho
    if (-not ((Tem-Node) -and (Tem-Git) -and (Tem-Chrome))) {
      Parar "Algum programa não foi instalado. Reinicie o computador e abra este instalador de novo. Se repetir, instale à mão: $sites"
    }
  }
  Certo 'Node.js, Git e Google Chrome'

  Passo '3 de 6: baixando a versão mais nova do robô'
  $env:GIT_TERMINAL_PROMPT = '0'
  $null = New-Item -ItemType Directory -Force -Path $base, $robo
  if (Test-Path (Join-Path $clone '.git')) {
    Executar 'baixar o robô' { & git.exe -C $clone fetch --quiet origin main }
  } else {
    Executar 'baixar o robô' { & git.exe clone --quiet --depth 1 --branch main $repositorio $clone }
  }
  $versao = (& git.exe -C $clone rev-parse 'origin/main:robo-caixaaqui' | Out-String).Trim()
  if ($versao -notmatch '^[0-9a-f]{40}$') { Parar 'O robô baixado veio incompleto. Abra o instalador de novo.' }

  $pacote = Join-Path $base 'robo.tar'
  try {
    Executar 'preparar os arquivos' { & git.exe -C $clone archive --format=tar "--output=$pacote" origin/main robo-caixaaqui }
    # Dentro da pasta: assim o caminho com acento (nome do usuário) não atrapalha o tar.
    Push-Location (Join-Path $base 'rafael-bot')
    try { Executar 'copiar os arquivos' { & "$env:SystemRoot\System32\tar.exe" -xf '..\robo.tar' } } finally { Pop-Location }
  } finally {
    Remove-Item $pacote -Force -ErrorAction SilentlyContinue
  }
  if (-not (Test-Path (Join-Path $robo 'src\main.ts'))) { Parar 'O robô baixado veio incompleto. Abra o instalador de novo.' }

  # O Windows precisa de fim de linha CRLF nos .bat e .vbs.
  $latino = [Text.Encoding]::GetEncoding(28591)
  Get-ChildItem $robo -File | Where-Object { $_.Extension -in '.bat', '.vbs' } | ForEach-Object {
    [IO.File]::WriteAllText($_.FullName, ([IO.File]::ReadAllText($_.FullName, $latino) -replace "`r?`n", "`r`n"), $latino)
  }
  Certo "versão $($versao.Substring(0, 7))"

  Passo '4 de 6: chave do robô'
  $configuracao = Join-Path $robo '.env'
  if ((Test-Path $configuracao) -and (Select-String -Path $configuracao -Pattern '^CAIXA_ROBOT_API_KEY=.+' -Quiet)) {
    Certo 'este computador já tem a chave guardada'
  } else {
    $chave = ''
    for ($vez = 1; $vez -le 3 -and -not $chave; $vez++) {
      $digitada = if ($teste) { $env:ROBO_TESTE_CHAVE } else { Ler-Chave }
      if (-not $digitada) { Write-Host '  Nada foi colado. Tente de novo.' -ForegroundColor Yellow; continue }
      switch (Conferir-Chave $digitada) {
        'certa' { $chave = $digitada }
        'errada' { Write-Host '  Essa chave não foi aceita. Confira se copiou inteira.' -ForegroundColor Yellow }
        default { Parar 'O servidor da Effectus não respondeu. Confira a internet e abra o instalador de novo em alguns minutos.' }
      }
    }
    if (-not $chave) { Parar 'A chave não foi aceita. Peça a chave certa a um administrador e abra o instalador de novo.' }
    $linhas = @(
      "EFFECTUS_API_URL=$servidor", "CAIXA_ROBOT_API_KEY='$chave'", 'DRY_RUN=false', 'POLL_SECONDS=20',
      'KEEPALIVE_MINUTES=4', 'BROWSER_CHANNEL=chrome', 'PROFILE_DIR=./perfil-navegador', ''
    )
    [IO.File]::WriteAllText($configuracao, ($linhas -join "`r`n"), (New-Object Text.UTF8Encoding($false)))
    Certo 'chave aceita e guardada só neste computador'
  }

  Passo '5 de 6: preparando o robô (pode levar alguns minutos)'
  Push-Location $robo
  try { Executar 'preparar o robô' { & npm.cmd install --no-fund --no-audit --loglevel=error } } finally { Pop-Location }
  Copy-Item (Join-Path $robo 'package-lock.json') (Join-Path $robo 'node_modules\.package-lock-copia.json') -Force
  # Por último: só vale como instalado se tudo acima deu certo.
  [IO.File]::WriteAllText((Join-Path $robo '.versao-robo'), "$versao`n")
  Certo 'robô preparado'

  Passo '6 de 6: ligando o robô'
  if ($teste) {
    Certo 'modo teste: robô não foi ligado'
  } else {
    '' | & cmd.exe /c "`"$robo\instalar-inicio-automatico.bat`"" | Out-Null
    if (-not (Test-Path $atalho)) { Write-Host '  Não consegui criar o início automático: abra depois o instalar-inicio-automatico.bat.' -ForegroundColor Yellow }

    $registro = Join-Path $robo 'logs\robo.log'
    Remove-Item $registro -Force -ErrorAction SilentlyContinue
    & "$env:SystemRoot\System32\wscript.exe" "$robo\iniciar-robo-oculto.vbs"
    $ligou = $false
    for ($i = 0; $i -lt 45 -and -not $ligou; $i++) {
      Start-Sleep -Seconds 2
      $ligou = (Test-Path $registro) -and (Select-String -Path $registro -Pattern 'Situa|Sess|Em espera' -Encoding UTF8 -Quiet)
    }
    if (-not $ligou) { Parar "O robô foi instalado, mas não confirmou que ligou. Mande este arquivo a um administrador: $registro" }
    Certo 'robô ligado'
  }

  Write-Host ''
  Write-Host '  PRONTO! O robô está instalado.' -ForegroundColor Green
  Write-Host "  Este computador aparece no site como: $env:COMPUTERNAME"
  Write-Host '  Para usar este computador: no site, Propostas > Entrar no CAIXA Aqui, e escolha ele.'
  Write-Host '  Pode apagar este instalador. As próximas versões chegam sozinhas.'
  $global:saida = 0
} catch {
  $mensagem = "$($_.Exception.Message)"
  Write-Host ''
  if ($mensagem.StartsWith('PARAR:')) { Write-Host "  $($mensagem.Substring(6))" -ForegroundColor Yellow }
  else { Write-Host "  Deu um erro que eu não esperava: $mensagem" -ForegroundColor Red; Write-Host '  Tire uma foto desta tela e mande a um administrador.' }
}
