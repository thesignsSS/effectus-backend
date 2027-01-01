@echo off
rem Instalador do robo CAIXA Aqui. E baixado pelo site, um para cada computador:
rem Propostas - Entrar no CAIXA Aqui - Adicionar computador.
rem Nao leva o robo nem a chave: baixa a versao mais nova do GitHub e troca o
rem codigo (uma vez, 24 horas) pela chave deste computador.
set "ROBO_INSTALADOR=%~f0"
set "ROBO_OPCAO=%~1"
set "ROBO_LER=$t=[IO.File]::ReadAllText($env:ROBO_INSTALADOR,[Text.Encoding]::UTF8); & ([scriptblock]::Create($t.Substring($t.IndexOf('#'+'INICIO'))))"
if "%ROBO_OPCAO%"=="teste" goto teste
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "%ROBO_LER%"
exit /b 0
:teste
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "%ROBO_LER%; exit $global:saida"
exit /b %errorlevel%

#INICIO
# Daqui para baixo e PowerShell (o .bat acima le este mesmo arquivo).
$codigo = '@@CODIGO@@'
$nome = '@@NOME@@'
$global:saida = 1
$nome = if ($nome.StartsWith('@@')) { $env:COMPUTERNAME } else { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($nome)) }

# "teste" (sem janela) e ROBO_TESTE_PASTA (com janela): monta tudo em outra pasta,
# sem instalar programas, sem atalho e sem ligar o robô.
$estado = [hashtable]::Synchronized(@{
  Codigo   = $codigo
  Teste    = [bool]$env:ROBO_TESTE_PASTA
  Base     = if ($env:ROBO_TESTE_PASTA) { $env:ROBO_TESTE_PASTA } else { Join-Path $env:USERPROFILE 'effectus' }
  Servidor = if ($env:ROBO_TESTE_PASTA) { $env:ROBO_TESTE_SERVIDOR } else { 'https://api.effectuscb.com/api' }
  Registro = Join-Path $env:TEMP 'instalar-robo-caixa.log'
  Etapa = 0; Texto = ''; Fim = $false; Erro = ''; Detalhe = ''
})

$etapas = @(
  'Conferindo este computador', 'Instalando os programas necessários', 'Baixando a versão mais nova do robô',
  'Autorizando este computador', 'Preparando o robô', 'Ligando o robô'
)

# ---- Trabalho (roda por trás da janela) -------------------------------------
$trabalho = {
  param($estado)
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $base = $estado.Base
  $servidor = $estado.Servidor
  $teste = $estado.Teste
  $clone = Join-Path $base 'effectus-backend'
  $robo = Join-Path $base 'rafael-bot\robo-caixaaqui'
  $configuracao = Join-Path $robo '.env'
  $atalho = Join-Path ([Environment]::GetFolderPath('Startup')) 'Robo CAIXA Aqui.lnk'

  function Parar($texto) { throw "PARAR:$texto" }
  function Anotar($texto) { "[$(Get-Date -Format 'HH:mm:ss')] $texto" | Out-File $estado.Registro -Append -Encoding utf8 }
  function Etapa($numero) { $estado.Etapa = $numero; Anotar "Etapa $numero" }

  # Programas escrevem avisos na saída de erro: aqui só vale o código de saída.
  function Rodar([scriptblock]$comando) {
    $ErrorActionPreference = 'Continue'
    & $comando 2>&1 | ForEach-Object { "$_" } | Out-File $estado.Registro -Append -Encoding utf8
    return $LASTEXITCODE
  }
  function Executar($descricao, [scriptblock]$comando) {
    if ((Rodar $comando) -ne 0) { Parar "Não consegui $descricao. Confira a internet e tente de novo." }
  }

  function Tem-Node {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return $false }
    return [int](((& node.exe -v) -replace '^v', '').Split('.')[0]) -ge 22
  }
  function Tem-Git { return [bool](Get-Command git.exe -ErrorAction SilentlyContinue) }
  function Tem-Chrome {
    foreach ($raiz in $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA) {
      if ($raiz -and (Test-Path (Join-Path $raiz 'Google\Chrome\Application\chrome.exe'))) { return $true }
    }
    return $false
  }

  function Pedir($rota, $corpo, $chave) {
    $cabecalhos = @{}
    if ($chave) { $cabecalhos['x-robot-key'] = $chave }
    try {
      $resposta = Invoke-WebRequest -UseBasicParsing -Method Post -Uri "$servidor/caixa-robot/$rota" -Headers $cabecalhos `
        -ContentType 'application/json' -Body ($corpo | ConvertTo-Json -Compress) -TimeoutSec 60
      return @{ Codigo = 200; Dados = ($resposta.Content | ConvertFrom-Json) }
    } catch {
      if ($_.Exception.Response) { return @{ Codigo = [int]$_.Exception.Response.StatusCode } }
      return @{ Codigo = 0 }
    }
  }

  # Chave que já está neste computador: 'certa', 'errada' ou '' (não tem).
  function Conferir-ChaveGuardada {
    if (-not (Test-Path $configuracao)) { return '' }
    $linha = Get-Content $configuracao | Where-Object { $_ -match '^CAIXA_ROBOT_API_KEY=.+' } | Select-Object -First 1
    if (-not $linha) { return '' }
    $chave = ($linha -replace '^CAIXA_ROBOT_API_KEY=', '').Trim().Trim('"', "'")
    switch ((Pedir 'laudo/cartorios/known' @{ uf = 'CE' } $chave).Codigo) {
      200 { return 'certa' }
      401 { return 'errada' }
      default { Parar 'O servidor da Effectus não respondeu. Confira a internet e tente de novo em alguns minutos.' }
    }
  }

  try {
    Etapa 1
    if (-not [Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Version.Build -lt 17763) {
      Parar 'O robô precisa do Windows 10 (atualizado) ou 11, de 64 bits.'
    }
    $guardada = Conferir-ChaveGuardada
    if (-not $teste) {
      $usuario = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
      if ($usuario.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Parar 'Abra o instalador com dois cliques, sem "Executar como administrador".'
      }
      $ligados = @(Get-CimInstance Win32_Process -Filter "Name='cmd.exe' OR Name='node.exe'" |
        Where-Object { $_.CommandLine -match 'iniciar-robo\.bat|robo-caixaaqui' })
      $outraPasta = @($ligados | Where-Object { $_.CommandLine.IndexOf($robo, [StringComparison]::OrdinalIgnoreCase) -lt 0 -and $_.CommandLine -match 'iniciar-robo\.bat' })
      if (-not $outraPasta -and (Test-Path $atalho)) {
        $destino = (New-Object -ComObject WScript.Shell).CreateShortcut($atalho).WorkingDirectory
        if ($destino -and $destino.TrimEnd('\') -ne $robo -and (Test-Path $destino)) { $outraPasta = @($destino) }
      }
      if ($outraPasta) { Parar 'Este computador já tem o robô, instalado em outra pasta. Não precisa instalar de novo: ele se atualiza sozinho.' }
      if ($ligados) {
        if ($guardada -eq 'certa') { Parar 'O robô já está instalado e ligado neste computador. Não precisa instalar de novo: ele se atualiza sozinho.' }
        # Acesso cancelado e instalado de novo: desliga o antigo para trocar a chave.
        $null = Rodar { '' | & cmd.exe /c "`"$robo\parar-robo.bat`"" }
      }
    }
    if ($guardada -ne 'certa' -and $estado.Codigo.StartsWith('@@')) {
      Parar 'Este arquivo é só o modelo. Peça o instalador a um administrador: no site, Propostas > Entrar no CAIXA Aqui > Adicionar computador.'
    }

    Etapa 2
    $faltam = @()
    if (-not (Tem-Node)) { $faltam += @{ Nome = 'Node.js'; Id = 'OpenJS.NodeJS.LTS'; Site = 'nodejs.org' } }
    if (-not (Tem-Git)) { $faltam += @{ Nome = 'Git'; Id = 'Git.Git'; Site = 'git-scm.com' } }
    if (-not (Tem-Chrome)) { $faltam += @{ Nome = 'Google Chrome'; Id = 'Google.Chrome'; Site = 'google.com/chrome' } }
    if ($faltam.Count -gt 0) {
      $sites = ($faltam | ForEach-Object { "$($_.Nome) ($($_.Site))" }) -join ', '
      if ($teste) { Parar "Faltam programas: $sites" }
      if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) { Parar "Este Windows não instala programas sozinho. Instale e abra de novo: $sites" }
      foreach ($programa in $faltam) {
        $estado.Texto = "$($programa.Nome): se o Windows pedir permissão, clique em Sim."
        $id = $programa.Id
        $null = Rodar { & winget.exe install --id $id --exact --source winget --silent --disable-interactivity --accept-package-agreements --accept-source-agreements }
      }
      $estado.Texto = ''
      $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
      if (-not ((Tem-Node) -and (Tem-Git) -and (Tem-Chrome))) {
        Parar "Algum programa não foi instalado. Reinicie o computador e abra este instalador de novo. Se repetir, instale antes: $sites"
      }
    }

    Etapa 3
    $env:GIT_TERMINAL_PROMPT = '0'
    $null = New-Item -ItemType Directory -Force -Path $base, $robo
    if (Test-Path (Join-Path $clone '.git')) {
      Executar 'baixar o robô' { & git.exe -C $clone fetch --quiet origin main }
    } else {
      Executar 'baixar o robô' { & git.exe clone --quiet --depth 1 --branch main 'https://github.com/thesignsSS/effectus-backend.git' $clone }
    }
    $versao = (& git.exe -C $clone rev-parse 'origin/main:robo-caixaaqui' | Out-String).Trim()
    if ($versao -notmatch '^[0-9a-f]{40}$') { Parar 'O robô baixado veio incompleto. Tente de novo.' }
    $pacote = Join-Path $base 'robo.tar'
    try {
      Executar 'preparar os arquivos' { & git.exe -C $clone archive --format=tar "--output=$pacote" origin/main robo-caixaaqui }
      # Dentro da pasta: assim o caminho com acento (nome do usuário) não atrapalha o tar.
      Push-Location (Join-Path $base 'rafael-bot')
      try { Executar 'copiar os arquivos' { & "$env:SystemRoot\System32\tar.exe" -xf '..\robo.tar' } } finally { Pop-Location }
    } finally {
      Remove-Item $pacote -Force -ErrorAction SilentlyContinue
    }
    if (-not (Test-Path (Join-Path $robo 'src\main.ts'))) { Parar 'O robô baixado veio incompleto. Tente de novo.' }
    # O Windows precisa de fim de linha CRLF nos .bat e .vbs.
    $latino = [Text.Encoding]::GetEncoding(28591)
    Get-ChildItem $robo -File | Where-Object { $_.Extension -in '.bat', '.vbs' } | ForEach-Object {
      [IO.File]::WriteAllText($_.FullName, ([IO.File]::ReadAllText($_.FullName, $latino) -replace "`r?`n", "`r`n"), $latino)
    }

    Etapa 4
    if ($guardada -ne 'certa') {
      $resposta = Pedir 'install' @{ code = $estado.Codigo } ''
      if ($resposta.Codigo -eq 410) { Parar 'Este instalador já foi usado, venceu (vale 24 horas) ou foi cancelado. Peça outro a um administrador.' }
      if ($resposta.Codigo -ne 200 -or -not $resposta.Dados.key) { Parar 'O servidor da Effectus não respondeu. Tente de novo em alguns minutos.' }
      $linhas = @(
        "EFFECTUS_API_URL=$servidor", "CAIXA_ROBOT_API_KEY=$($resposta.Dados.key)", 'DRY_RUN=false', 'POLL_SECONDS=20',
        'KEEPALIVE_MINUTES=4', 'BROWSER_CHANNEL=chrome', 'PROFILE_DIR=./perfil-navegador', ''
      )
      [IO.File]::WriteAllText($configuracao, ($linhas -join "`r`n"), (New-Object Text.UTF8Encoding($false)))
    }

    Etapa 5
    Push-Location $robo
    try { Executar 'preparar o robô' { & npm.cmd install --no-fund --no-audit --loglevel=error } } finally { Pop-Location }
    Copy-Item (Join-Path $robo 'package-lock.json') (Join-Path $robo 'node_modules\.package-lock-copia.json') -Force
    # Por último: só vale como instalado se tudo acima deu certo.
    [IO.File]::WriteAllText((Join-Path $robo '.versao-robo'), "$versao`n")

    Etapa 6
    if (-not $teste) {
      $null = Rodar { '' | & cmd.exe /c "`"$robo\instalar-inicio-automatico.bat`"" }
      if (-not (Test-Path $atalho)) { $estado.Detalhe = 'O robô não vai abrir sozinho com o Windows. Avise um administrador.' }
      $diario = Join-Path $robo 'logs\robo.log'
      Remove-Item $diario -Force -ErrorAction SilentlyContinue
      & "$env:SystemRoot\System32\wscript.exe" "$robo\iniciar-robo-oculto.vbs"
      $ligou = $false
      for ($i = 0; $i -lt 45 -and -not $ligou; $i++) {
        Start-Sleep -Seconds 2
        $ligou = (Test-Path $diario) -and (Select-String -Path $diario -Pattern 'Situa|Sess|Em espera' -Encoding UTF8 -Quiet)
      }
      if (-not $ligou) { Parar "O robô foi instalado, mas não confirmou que ligou. Mande este arquivo a um administrador: $diario" }
    }
    Anotar 'Instalado'
  } catch {
    $mensagem = "$($_.Exception.Message)"
    Anotar "ERRO: $mensagem $($_.ScriptStackTrace)"
    $estado.Erro = if ($mensagem.StartsWith('PARAR:')) { $mensagem.Substring(6) } else {
      "Algo não esperado aconteceu. Mande este arquivo a um administrador: $($estado.Registro)"
    }
  } finally {
    $estado.Fim = $true
  }
}

"Instalador do robo CAIXA Aqui" | Out-File $estado.Registro -Encoding utf8

if ($env:ROBO_OPCAO -eq 'teste') {
  & $trabalho $estado
  if ($estado.Erro) { Write-Host "ERRO na etapa $($estado.Etapa): $($estado.Erro)" } else { Write-Host "INSTALADO: $nome"; $global:saida = 0 }
  return
}

# ---- Janela -----------------------------------------------------------------
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$azul = [Drawing.Color]::FromArgb(0, 74, 198)
$verde = [Drawing.Color]::FromArgb(22, 128, 61)
$vermelho = [Drawing.Color]::FromArgb(186, 26, 26)
$cinza = [Drawing.Color]::FromArgb(150, 150, 155)

function Texto($pai, $conteudo, $x, $y, $largura, $altura, $tamanho = 10, $estilo = 'Regular') {
  $item = New-Object Windows.Forms.Label
  $item.Text = $conteudo
  $item.SetBounds($x, $y, $largura, $altura)
  $item.Font = New-Object Drawing.Font('Segoe UI', $tamanho, [Drawing.FontStyle]$estilo)
  $pai.Controls.Add($item)
  return $item
}

$janela = New-Object Windows.Forms.Form
$janela.Text = 'Instalar o robô CAIXA Aqui'
$janela.ClientSize = New-Object Drawing.Size(560, 400)
$janela.StartPosition = 'CenterScreen'
$janela.FormBorderStyle = 'FixedSingle'
$janela.MaximizeBox = $false
$janela.BackColor = [Drawing.Color]::White
$janela.AutoScaleMode = 'None'

$topo = New-Object Windows.Forms.Panel
$topo.SetBounds(0, 0, 560, 64)
$topo.BackColor = $azul
$janela.Controls.Add($topo)
$titulo = Texto $topo 'Robô CAIXA Aqui' 24 16 510 34 15 'Bold'
$titulo.ForeColor = [Drawing.Color]::White

$principal = Texto $janela '' 24 84 512 30 12 'Bold'
$corpo = Texto $janela '' 24 122 512 200
$linhas = @(0..5 | ForEach-Object { Texto $janela '' 24 (122 + 27 * $_) 512 24 })
$aviso = Texto $janela '' 24 288 512 22 9
$aviso.ForeColor = $azul
$barra = New-Object Windows.Forms.ProgressBar
$barra.SetBounds(24, 314, 512, 10)
$barra.Style = 'Marquee'
$janela.Controls.Add($barra)

$rodape = New-Object Windows.Forms.Panel
$rodape.SetBounds(0, 340, 560, 60)
$rodape.BackColor = [Drawing.Color]::FromArgb(243, 244, 248)
$janela.Controls.Add($rodape)
function Botao($x) {
  $item = New-Object Windows.Forms.Button
  $item.SetBounds($x, 14, 120, 32)
  $item.Font = New-Object Drawing.Font('Segoe UI', 10)
  $rodape.Controls.Add($item)
  return $item
}
$cancelar = Botao 286
$avancar = Botao 416
$cancelar.Text = 'Cancelar'
$janela.AcceptButton = $avancar
$tela = @{ Nome = '' }

function Mostrar($qual) {
  $tela.Nome = $qual
  $trabalhando = $qual -eq 'instalando'
  $corpo.Visible = -not $trabalhando
  foreach ($linha in $linhas) { $linha.Visible = $trabalhando }
  $barra.Visible = $trabalhando
  $aviso.Visible = $trabalhando
  $cancelar.Visible = $qual -in 'inicio', 'confirmar', 'erro'
  $avancar.Enabled = -not $trabalhando
  $principal.ForeColor = [Drawing.Color]::Black
  switch ($qual) {
    'inicio' {
      $principal.Text = 'Bem-vindo!'
      $corpo.Text = "Este assistente instala o robô neste computador:`n`n    $nome`n`nÉ uma vez só. Depois, o robô se atualiza sozinho.`n`nVocê não precisa digitar nada. Clique em Avançar."
      $avancar.Text = 'Avançar'
    }
    'confirmar' {
      $principal.Text = 'Tudo pronto para instalar'
      $corpo.Text = "Se faltarem, também serão instalados o Node.js, o Git e o Google Chrome. Ao continuar, você aceita os termos de uso desses programas.`n`nSe o Windows pedir permissão, clique em Sim.`n`nPode levar alguns minutos. Deixe o computador ligado e com internet."
      $avancar.Text = 'Instalar'
    }
    'instalando' { $principal.Text = 'Instalando...'; $avancar.Text = 'Aguarde' }
    'pronto' {
      $principal.Text = 'Pronto! O robô está instalado e ligado.'
      $principal.ForeColor = $verde
      $corpo.Text = "Este computador aparece no site como:`n`n    $nome`n`nPara usar o robô nele, um administrador escolhe este computador em Propostas > Entrar no CAIXA Aqui.`n`nPode apagar o instalador. $($estado.Detalhe)"
      $avancar.Text = 'Concluir'
    }
    'erro' {
      $principal.Text = 'Não deu para terminar'
      $principal.ForeColor = $vermelho
      $corpo.Text = $estado.Erro
      $avancar.Text = 'Tentar de novo'
      $cancelar.Text = 'Fechar'
    }
  }
  # Enter segue em frente, não cancela.
  $janela.ActiveControl = $avancar
}

function Comecar {
  $estado.Etapa = 0; $estado.Texto = ''; $estado.Fim = $false; $estado.Erro = ''; $estado.Detalhe = ''
  Mostrar 'instalando'
  $script:execucao = [PowerShell]::Create()
  $null = $script:execucao.AddScript($trabalho.ToString()).AddArgument($estado)
  $null = $script:execucao.BeginInvoke()
  $relogio.Start()
}

$relogio = New-Object Windows.Forms.Timer
$relogio.Interval = 300
$relogio.Add_Tick({
  for ($i = 0; $i -lt 6; $i++) {
    $feita = $i + 1 -lt $estado.Etapa
    $atual = $i + 1 -eq $estado.Etapa
    $marca = if ($feita) { [char]0x2713 } elseif ($atual) { [char]0x25B6 } else { [char]0x2022 }
    $linhas[$i].Text = "$marca  $($etapas[$i])"
    $linhas[$i].ForeColor = if ($feita) { $verde } elseif ($atual) { [Drawing.Color]::Black } else { $cinza }
  }
  $aviso.Text = $estado.Texto
  if ($estado.Fim) {
    $relogio.Stop()
    $script:execucao.Dispose()
    if ($estado.Erro) { Mostrar 'erro' } else { Mostrar 'pronto' }
  }
})
$avancar.Add_Click({
  switch ($tela.Nome) {
    'inicio' { Mostrar 'confirmar' }
    'confirmar' { Comecar }
    'erro' { Comecar }
    'pronto' { $janela.Close() }
  }
})
$cancelar.Add_Click({ $janela.Close() })
$janela.Add_FormClosing({
  if ($tela.Nome -eq 'instalando') {
    $_.Cancel = $true
    $aviso.Text = 'Espere terminar: fechar agora deixaria a instalação pela metade.'
  }
})
$janela.Add_Shown({ $janela.Activate() })
Mostrar 'inicio'
$null = $janela.ShowDialog()
