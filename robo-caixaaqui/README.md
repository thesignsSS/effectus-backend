# Robô CAIXA Aqui

Cadastra no CAIXA Aqui os clientes das propostas enviadas pelo site Effectus,
usando a sessão que o operador abre à mão. O robô **nunca digita senha**.

```
Site (nova proposta) → servidor do bot lê os documentos → fila → ESTE ROBÔ → CAIXA Aqui
                                                              ↓
                                   resultado + print → site (aba "Cadastro CAIXA") + sino dos admins
```

## Onde roda

Num computador do escritório (Windows), ligado durante o expediente. Não roda na
nuvem: o CAIXA Aqui pode derrubar a sessão se o mesmo login aparecer em outro
lugar.

## Instalar (uma vez)

1. Instale o [Node.js LTS](https://nodejs.org) (22 ou mais novo) e o Google Chrome.
2. Copie esta pasta `robo-caixaaqui` para o computador (ex.: `C:\robo-caixaaqui`).
3. Copie `.env.example` para `.env` e preencha:
   - `EFFECTUS_API_URL`: endereço do servidor do bot terminando em `/api`
     (o mesmo do site, sem `/form-submissions`).
   - `CAIXA_ROBOT_API_KEY`: a mesma chave configurada no servidor
     (`CAIXA_ROBOT_API_KEY`). É uma chave só do robô, diferente da do site.
   - Deixe `DRY_RUN=true` até conferir os primeiros cadastros.
4. Dê dois cliques em `iniciar-robo-oculto.vbs`. O robô roda **sem janela**:
   fechar o terminal ou o Prompt de Comando não desliga o robô. Na primeira vez
   ele instala o que precisa.
   - Para ver o que ele está fazendo: `ver-log-robo.bat` (fechar essa janela
     não desliga o robô). O log fica em `logs\robo.log`.
   - Para desligar: `parar-robo.bat`.
   - Para depurar com a janela à vista, ainda dá para usar `iniciar-robo.bat`
     (aí fechar a janela desliga o robô).
5. Para o robô abrir sozinho, sem janela, quando o Windows ligar, dê dois
   cliques em `instalar-inicio-automatico.bat` (uma vez só; rode de novo se o
   atalho for da versão antiga). Ele põe um atalho na pasta "Inicializar" do
   Windows. Para desfazer: `remover-inicio-automatico.bat`.

### Computador sempre ligado

- **Reabre sozinho:** se o robô fechar por erro, queda de internet ou porque
  alguém fechou o Chrome dele, ele abre de novo em 30 segundos.
  Para desligar de vez, use `parar-robo.bat`.
- **Login no Windows:** o robô só abre depois que o usuário entra no Windows
  (o Chrome precisa de uma área de trabalho). Para ele voltar sozinho depois de
  queda de energia ou atualização do Windows, configure o Windows desse
  computador para entrar automaticamente no usuário e para não suspender
  (Configurações → Sistema → Energia → "Nunca"). No BIOS, se tiver, ligue
  "ligar após queda de energia" (Restore on AC power loss).
- **Login no CAIXA Aqui:** depois de reiniciar, qualquer admin entra pelo site
  (Propostas → "Entrar no CAIXA Aqui").
- **Mais de um computador:** o robô pode ficar ligado em vários, mas só um
  trabalha: o que um admin escolheu no site (Propostas → "Entrar no CAIXA
  Aqui"). Ao trocar, o anterior termina o cadastro, fecha as sessões da Caixa
  (CAIXA Aqui e SIOPI) e fica em espera. Cada computador precisa da própria
  pasta (fora do OneDrive) e do próprio clone do `effectus-backend` ao lado,
  para se atualizar sozinho. O nome de cada um é trocado no site.

## Uso no dia a dia

1. Abra o `iniciar-robo-oculto.vbs`. Abre uma janela do Chrome só do robô.
2. Entre no CAIXA Aqui com o seu operador. Dá para fazer de dois jeitos:
   - **Pelo site**, de qualquer computador ou celular: em Propostas, clique em
     **"Entrar no CAIXA Aqui"**. Aparece a tela do robô ao vivo: clique nos
     campos e digite. Qualquer admin pode entrar assim.
   - **Nesta janela**, como sempre.

   Quando o menu aparecer, o robô começa a trabalhar sozinho. O site mostra o
   operador logado ("Robô CAIXA: online (RAFAEL)").
3. Para usar o CAIXA Aqui você mesmo, abra **outra aba nessa mesma janela**
   (a primeira aba é do robô). Não feche a janela.
4. Se a sessão cair, os admins recebem no sino **"Sessão do CAIXA Aqui caiu"**.
   Entre de novo pelo site ou na janela do robô; os cadastros esperam na fila.
5. Para desligar, use `parar-robo.bat`.

O robô recarrega o menu a cada `KEEPALIVE_MINUTES` minutos parado para a sessão
não expirar por inatividade. Confirme com o convênio que esse uso é permitido.

## O que o robô faz em cada cadastro

1. Abre **Cadastro de Clientes** (direto pelo endereço; se não abrir, pelos
   menus Serviços ao Cliente → Negócios → Cadastro de Clientes).
2. Digita o CPF e clica em **Consultar**. Se aparecer **Identificação Positiva**
   (CPF que a Caixa já conhece), responde com o primeiro nome do pai e o número
   da CNH do cadastro e clica em **Consultar**.
3. Decide:
   - mensagem de bloqueio/restrição → **Bloqueado** (não preenche nada);
   - formulário vazio → preenche;
   - formulário que já vem com dados → completa o que falta e atualiza o que
     difere do site; o que a Caixa tem e o site não tem fica como está.
4. Preenche cada parte (Dados Cadastrais, Cônjuge, Endereço, Telefone, E-mail,
   Renda, Dependentes, Despesas, Agência), avançando pela seta **›**.
5. Se **qualquer** campo não puder ser preenchido (opção não existe, campo não
   encontrado, estado civil sem regime de bens…), **não conclui** e devolve
   **Conferir tela** com o motivo.
6. Clica em **Concluir Cadastro**, lê a mensagem, tira o print da página e
   devolve tudo ao servidor. O print também fica na pasta `prints/`.

Com `DRY_RUN=true` ele faz tudo até o passo 5, **salva as rendas (a Caixa exige para avançar), mas não clica
em Concluir**. Use para conferir na tela se os campos foram parar no lugar certo.

## Consulta de laudo no SIOPI

O robô abre uma segunda aba, **Habitação Caixa** (SIOPI), na mesma janela. Um admin entra no SIOPI nessa aba
no computador do robô (o robô não digita senha; a tela ao vivo do site mostra só o CAIXA Aqui). Enquanto o
SIOPI estiver deslogado, as consultas ficam na fila e o site avisa.

Para cada pedido de **Engenharia → Consulta de laudo** o robô só consulta: Imóvel Individual → matrícula +
cartório → Avaliação do Imóvel → ordem de serviço com laudo *Válido* mais recente → Dados de Engenharia. Lê
"Dados da Atribuição de Valor", tira o print dessa parte e devolve ao site. As ações que ele pode acionar no
SIOPI estão numa lista fechada em `src/siopi.ts`; Alterar, Excluir, Finalizar Laudo e Revisão ficam de fora.

## Como o robô acha os campos

Pelo texto que aparece ao lado de cada campo na tela (ex.: "Nome da Mãe"),
igual ao operador. As regras ficam em `src/cadastro.ts` (`fillVisibleFields`).
Se a Caixa mudar um texto, ajuste a regex correspondente.

O que ainda foi deduzido só pelos prints e precisa ser confirmado com as telas
reais (ver `simulado/caixa-simulado.ts`):

- a seta **›** entre as partes do formulário (o robô procura um link/imagem com
  cara de "avançar");
- o texto exato da mensagem de **cadastro bloqueado** e da mensagem depois de
  **Concluir Cadastro**;
- como a tela mostra um CPF **já cadastrado** (hoje: 3 ou mais destes campos
  vêm preenchidos: Nome da Mãe, Grau de Instrução, Estado Civil, CEP, PIS/NIS,
  Número);
- se "Salvar" da renda abre alguma janela pedindo comprovante de renda.

## Teste sem a Caixa

`simulado/` tem uma cópia das telas feita a partir dos prints. Para rodar
(não acessa a Caixa):

```bash
npm run simulado
```

Quando tiver o HTML real (Ctrl+S nas telas), ajuste a cópia simulada e rode de
novo antes de mexer no robô.
