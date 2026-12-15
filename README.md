# Bot WhatsApp para Cadastro de Cliente Caixa

## Intenção do projeto

Este projeto tem como objetivo automatizar o recebimento de documentos pelo
WhatsApp e transformar essas informações em dados estruturados para preencher o
cadastro de cliente no site da Caixa.

O fluxo esperado é:

1. O sistema conecta em uma conta do WhatsApp usando QR Code.
2. O usuário inicia uma remessa com uma mensagem padrão informando cliente e
   corretor.
3. O usuário envia documentos e mensagens adicionais pelo WhatsApp.
4. O sistema baixa os documentos, lê os textos e imagens, junta as mensagens
   adicionais e extrai as informações cadastrais.
5. As informações extraídas são normalizadas em um JSON com os campos usados no
   formulário da Caixa.
6. Com esse documento cadastral pronto, a automação planejada deve autenticar no
   site da Caixa, navegar até o formulário e preencher o cadastro.
7. Ao final, o corretor deve receber um e-mail de sucesso. Se algum passo falhar,
   o corretor deve receber um e-mail de falha com o motivo.

No estado atual do código, o bot já conecta ao WhatsApp, recebe documentos,
processa mensagens, usa OCR/IA para extrair dados e gera um relatório cadastral.
Propostas do site entram na fila do **robô CAIXA Aqui** (seção abaixo), que
preenche o cadastro usando a sessão aberta pelo operador. O fluxo do WhatsApp
ainda só gera o relatório (`NoopAutomationClient`).

## Mensagem padrão para iniciar

Para iniciar uma remessa, envie uma mensagem no WhatsApp com os dois campos:

```text
Novo cliente: Nome completo do cliente
Nome do corretor: Nome completo do corretor
```

Exemplo:

```text
Novo cliente: Maria Silva Santos
Nome do corretor: Joao Pereira
```

Depois disso, envie os documentos e mensagens adicionais. Quando terminar, envie:

```text
Finalizado
```

Ao receber `Finalizado`, o sistema espera a fila de documentos terminar e gera o
relatório cadastral com os dados extraídos.

## Modelo do JSON de cadastro

O sistema trabalha com um objeto JSON em que cada campo do formulário da Caixa é
uma chave, e cada valor é uma string. Quando uma informação não for encontrada, o
valor deve ficar vazio.

```json
{
  "CPF do Cliente": "",
  "Nome do Cliente Completo": "",
  "Declaração de Propósitos": "",
  "Movimentação de Conta de Depósito/Poupança": "",
  "Empréstimos/Financiamentos": "",
  "Financiamento Habitacional": "",
  "Investimentos": "",
  "Cartão de Crédito": "",
  "Seguros/Previdência Privada/Capitalização/Consórcios": "",
  "Operações Internacionais/Câmbio": "",
  "Nome do Cliente Reduzido": "",
  "Data de Nascimento": "",
  "Sexo": "",
  "Nacionalidade": "",
  "Naturalidade UF": "",
  "Naturalidade Município": "",
  "Nome do Pai": "",
  "Nome da Mãe": "",
  "Grau de Instrução": "",
  "PIS/NIS": "",
  "Tipo de Documento de Identificação": "",
  "Número da Carteira Nacional de Habilitação": "",
  "Órgão Emissor": "",
  "UF do Documento": "",
  "Data da 1ª Habilitação": "",
  "Data de Emissão": "",
  "Data Fim Validade": "",
  "Estado Civil": "",
  "Tipo de Ocupação": "",
  "Ocupação": "",
  "CEP": "",
  "Tipo de Logradouro": "",
  "Endereço": "",
  "Número": "",
  "Complemento": "",
  "Bairro": "",
  "UF do Endereço": "",
  "Município": "",
  "Tipo de Imóvel": "",
  "Ocupação do Imóvel": "",
  "Mês do Comprovante de Residência": "",
  "Ano do Comprovante de Residência": "",
  "Telefone Celular DDD": "",
  "Telefone Celular Número": "",
  "E-mail": "",
  "Característica da Renda": "",
  "Tipo de Fonte": "",
  "CPF/CNPJ da Fonte Pagadora": "",
  "Nome da Fonte Pagadora": "",
  "Ocupação da Renda Formal": "",
  "Data de Admissão": "",
  "Renda Bruta": "",
  "Renda Líquida": "",
  "Número de Dependentes": "",
  "Despesa Mensal com Aluguel": "",
  "Despesa Mensal com Condomínio": "",
  "Despesa Mensal com Pensão Alimentícia": "",
  "Agência de Relacionamento UF": "",
  "Agência de Relacionamento Município": "",
  "Código e Nome da Agência": ""
}
```

## IA e leitura de documentos

O projeto combina extração local com IA:

- OCR local opcional com Tesseract, habilitado por `OCR_PROVIDER=tesseract`.
- Extração por IA via OpenRouter, usando por padrão o modelo
  `google/gemini-3.8-flash`.
- Se `OPENROUTER_API_KEY` não estiver configurado, o sistema registra aviso e
  usa apenas a extração local.

A IA recebe textos extraídos dos documentos, imagens quando disponíveis e
mensagens adicionais da remessa. Ela deve responder somente JSON válido, usando
as mesmas chaves do modelo cadastral.

## O que o bot faz hoje

- Conecta no WhatsApp com Baileys.
- Mostra o QR Code no terminal e em uma página web local.
- Aceita documentos e imagens enviados durante uma remessa ativa.
- Ignora documentos quando não existe remessa iniciada.
- Registra mensagens adicionais enviadas durante a remessa.
- Salva documentos temporariamente em `tmp/uploads`.
- Envia documentos e relatórios para o storage configurado.
- Gera um relatório `.txt` com os campos cadastrais extraídos.
- Exibe documentos recebidos no painel web do QR Code.

## Stack

- Node.js
- TypeScript
- Baileys para WhatsApp
- Tesseract para OCR local
- OpenRouter para IA
- Supabase Storage
- Microsoft Graph API para OneDrive, fluxo pausado temporariamente
- Arquitetura em camadas com entrada MVC

## Como rodar em desenvolvimento

### 1. Instale as dependências

```bash
npm install
```

### 2. Crie o arquivo `.env`

Crie um arquivo `.env` na raiz do projeto. O fluxo principal salva documentos e
relatórios no Supabase Storage.

```env
STORAGE_PROVIDER=supabase
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
SUPABASE_BUCKET=docs-bot
SUPABASE_FOLDER=whatsapp
LOCAL_DOCUMENTS_MIRROR_ENABLED=false
WHATSAPP_ALLOWED_CHAT_NAME=docs_bot
QR_CODE_WEB_PORT=3334
FORM_SUBMISSION_HTTP_PORT=3335
OCR_PROVIDER=disabled
EFFECTUS_APP_BASE_URL=http://localhost:5173
```

Campos importantes:

- `WHATSAPP_ALLOWED_CHAT_NAME`: nome do grupo/chat que o bot deve aceitar.
- `WHATSAPP_ALLOWED_CHAT_ID`: opcional; se preenchido, restringe o bot a um chat
  específico do WhatsApp.
- `QR_CODE_WEB_PORT`: porta do painel web que mostra o QR Code e documentos.
- `FORM_SUBMISSION_HTTP_PORT`: porta da API de recebimento de formulários.
- `STORAGE_PROVIDER=supabase`: salva documentos e relatórios no bucket Supabase.
- `SUPABASE_BUCKET`: bucket onde os arquivos serão enviados.
- `SUPABASE_FOLDER`: pasta base dentro do bucket.
- `LOCAL_DOCUMENTS_MIRROR_ENABLED=false`: desliga a cópia local em pasta do PC.
- `OCR_PROVIDER=disabled`: deixa OCR desligado no primeiro teste.
- `EFFECTUS_APP_BASE_URL`: URL pública do sistema web para montar o link
  "Responder comentário" enviado no WhatsApp.

### 3. Rode o bot em modo dev

```bash
npm run dev
```

Esse comando executa `src/main.ts` com `tsx watch`. Sempre que o código mudar, o
processo reinicia automaticamente.

### 4. Conecte o WhatsApp pelo QR Code

Quando o bot iniciar, o QR Code aparece em dois lugares:

```text
Terminal
http://localhost:3334
```

Abra `http://localhost:3334` no navegador para ver o painel web. Esse painel
mostra o QR Code do WhatsApp e a lista de documentos recebidos na sessão.

No celular:

1. Abra o WhatsApp.
2. Vá em aparelhos conectados.
3. Escaneie o QR Code exibido no terminal ou no painel web.
4. Depois da conexão, envie mensagens no grupo/chat configurado.

### 5. Inicie uma remessa pelo WhatsApp

No chat permitido, envie:

```text
Novo cliente: Maria Silva Santos
Nome do corretor: Joao Pereira
```

Depois envie documentos, imagens ou mensagens adicionais. Para encerrar e gerar
o relatório cadastral, envie:

```text
Finalizado
```

### 6. Verifique o resultado

Durante a execução, acompanhe:

- logs no terminal;
- painel web em `http://localhost:3334`;
- arquivos temporários em `tmp/uploads`;
- documentos/relatórios enviados ao bucket Supabase configurado.

O fluxo de OneDrive/pasta local está pausado temporariamente.

## Configuração do OneDrive real, pausada

O trecho de OneDrive foi deixado comentado no código por enquanto. Quando esse
fluxo voltar, configure `ONEDRIVE_PROVIDER=graph` ou `STORAGE_PROVIDER=onedrive`
e informe as credenciais Microsoft:

```env
ONEDRIVE_PROVIDER=graph
STORAGE_PROVIDER=onedrive
ONEDRIVE_TENANT_ID=common
ONEDRIVE_CLIENT_ID=seu-client-id
ONEDRIVE_CLIENT_SECRET=seu-client-secret
ONEDRIVE_REFRESH_TOKEN=seu-refresh-token
ONEDRIVE_FOLDER=/docs
```

Para gerar o `ONEDRIVE_REFRESH_TOKEN`, configure esta redirect URI no app da
Microsoft:

```text
http://localhost:3333/auth/onedrive/callback
```

Depois rode:

```bash
npm run onedrive:auth
```

O script abre o fluxo de autenticação da Microsoft. Ao finalizar, ele imprime o
`ONEDRIVE_REFRESH_TOKEN`; copie esse valor para o `.env`.

Depois disso, rode novamente:

```bash
npm run dev
```

## Configuração de OCR e IA

Para habilitar OCR local com Tesseract:

```env
OCR_PROVIDER=tesseract
OCR_LANGUAGE=por
```

Para habilitar a extração com IA pelo OpenRouter:

```env
OPENROUTER_API_KEY=sua-chave
OPENROUTER_MODEL=google/gemini-3.8-flash
OPENROUTER_FALLBACK_MODEL=openai/gpt-4.1-mini
OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
```

Com `OPENROUTER_API_KEY` configurado, o sistema usa OpenRouter com o modelo
`google/gemini-3.8-flash` para ajudar a ler documentos e preencher o JSON
cadastral.

## Configuração do Supabase Storage

Configure o Supabase Storage:

```env
STORAGE_PROVIDER=supabase
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
SUPABASE_BUCKET=docs-bot
SUPABASE_FOLDER=whatsapp
LOCAL_DOCUMENTS_MIRROR_ENABLED=false
```

## Como rodar compilado

```bash
npm run build
npm start
```

## Scripts

- `npm run dev`: inicia o bot em modo desenvolvimento.
- `npm run build`: compila TypeScript para `dist`.
- `npm start`: roda a versão compilada.
- `npm run typecheck`: valida os tipos sem gerar arquivos.
- `npm run lint`: executa ESLint.
- `npm run onedrive:auth`: gera token de autenticação do OneDrive.

## Arquitetura

- `controllers`: entrada da aplicação e orquestração de mensagens.
- `use-cases`: regras de negócio e fluxos de processamento.
- `services`: serviços de aplicação, filas, arquivos, sessões e storage.
- `domain`: entidades, constantes e interfaces.
- `infra`: adaptadores concretos para WhatsApp, QR Code, storage, OCR, IA,
  OneDrive, logs e automação.
- `config`: leitura das variáveis de ambiente.
- `frontend`: painel web local para QR Code e documentos recebidos.

## Robô CAIXA Aqui (cadastro automático)

Propostas enviadas pelo site viram um **pedido de cadastro** na tabela
`caixa_registration_jobs` (SQL no repositório do site, `rafael-bot-app/supabase/migrations/20261208120000_caixa_registration_robot.sql`,
aplicado pelo workflow de deploy do Supabase de lá).

1. `ProcessFormSubmissionUseCase` chama `CaixaRegistrationService.startForProposal`
   (só com `CAIXA_ROBOT_ENABLED=true`). A leitura roda em segundo plano, uma por vez,
   reaproveitando `ExtractDocumentInfoUseCase` + `GenerateCustomerRegistrationReportUseCase.extractRegistrationData`
   (o mesmo OCR/IA do fluxo do WhatsApp).
2. CPF, e-mail e telefone digitados no site prevalecem sobre a leitura; campos que a Caixa pede e não vêm dos
   documentos recebem padrão (`applyCaixaDefaults`: propósitos, dependentes 0, despesas 0,00, agência das variáveis
   `CAIXA_DEFAULT_AGENCY_*`).
3. `findMissingCaixaFields` (`src/app/domain/constants/caixa-registration-rules.ts`) decide se vai para a fila
   (`queued`) ou espera o admin completar (`missing_data`). Casado sem regime de bens conta como faltando, porque
   o CAIXA Aqui tem uma opção por regime.
4. O robô (`robo-caixaaqui/`, roda num PC do escritório com a sessão aberta pelo operador) pega pedidos e devolve
   o resultado com print. Instalação e funcionamento: [robo-caixaaqui/README.md](robo-caixaaqui/README.md).
5. Admins recebem no sino `caixa_registration_completed`, `caixa_registration_attention` (faltam dados, bloqueado,
   falhou, conferir, já tinha cadastro) e `caixa_robot_session_lost` (só na troca para sessão caída).

Rotas (em `src/app/infra/http/caixa-registration-http.routes.ts`):

| Rota | Quem usa | Autenticação |
|------|----------|--------------|
| `POST /api/caixa-robot/heartbeat` `{state: ready\|busy\|logged_out, message, robotVersion}` | robô | `x-robot-key: CAIXA_ROBOT_API_KEY` |
| `POST /api/caixa-robot/claim` → `{job: {id, proposalId, clientCpf, clientName, attempts, data} \| null}` | robô | idem |
| `POST /api/caixa-robot/jobs/:id/result` `{status, message, screenshotBase64?}` | robô | idem |
| `GET /api/proposals/:id/caixa-registration?brokerUserId=` | site | chave do site; dados completos só para admin |
| `PATCH /api/proposals/:id/caixa-registration` `{brokerUserId, data, sendToRobot}` | site (admin) | chave do site |
| `POST /api/proposals/:id/caixa-registration/reextract` `{brokerUserId}` | site (admin) | chave do site; cria o pedido se não existir |
| `POST /api/proposals/:id/caixa-registration/reviewed` `{brokerUserId}` | site (admin) | chave do site |
| `GET /api/proposals/:id/caixa-registration/screenshot?brokerUserId=` | site (admin) | chave do site; PNG |
| `GET /api/proposals/:id/caixa-registration/itbi?brokerUserId=` | site (admin) | chave do site; dados do requerimento de ITBI (espelho da proposta + Cadastro CAIXA) |
| `POST /api/caixa-robot/laudo/claim` `{state: ready\|logged_out, message}` → `{job: {id, matricula, cartorio, uf, municipio, attempts} \| null}` | robô (SIOPI) | `x-robot-key`; só entrega pedido com o SIOPI logado |
| `POST /api/caixa-robot/laudo/:id/result` `{status, message, result?, screenshotBase64?}` | robô (SIOPI) | idem; `completed` anexa o print e comenta valor atribuído e validade |
| `GET\|POST /api/laudo-consultations` (`userId`; POST `{matricula, uf, municipio, cartorio, cartorioNome}`) | site (admin ou `can_consult_laudo`) | chave do site; lista traz `siopi` (sessão na janela do robô) |
| `GET /api/laudo-consultations/cartorios?userId=&uf=&municipio=` → `{status: pending\|running\|done\|failed, cartorios: [{codigo, nome}]}` | site (admin ou `can_consult_laudo`) | lista da lupa do Cartório no SIOPI; sem lista guardada, pede ao robô (o site pergunta de novo) |
| `POST /api/caixa-robot/laudo/cartorios/claim` · `…/cartorios/known {uf}` · `…/cartorios/result {uf, municipio, ok, cartorios, message}` | robô (SIOPI) | busca de cartório pela lupa; parado, o robô monta a lista do CE (tabela `siopi_cartorios`) |
| `GET\|POST /api/marketing/properties` · `GET\|POST …/:id` (POST = editar) · `POST …/:id/delete` · `POST …/:id/photos {filename, contentType, base64}` · `GET …/:id/photos/:photoId?userId=` · `POST …/:id/photos/:photoId/delete\|cover` | site (admin) | Marketing → Imóveis (tabela `marketing_properties`); foto JPG/PNG/WEBP até 10 MB, até 30 por imóvel, a 1ª é a capa |
| `GET /api/laudo-consultations/:id?userId=` · `POST …/:id/comments\|attachments\|retry` · `GET …/:id/attachments/:attachmentId?userId=` | site (admin ou `can_consult_laudo`) | chave do site; anexo em base64 até 10 MB |
| `GET /api/caixa-registrations/statuses?userId=&proposalIds=a,b` | site (admin) | chave do site; até 500 ids |
| `GET /api/caixa-robot/status?userId=` | site (admin) | chave do site; `online` = sinal nos últimos 3 min |

Proteções: o robô não recebe pedido enquanto a sessão está caída; pedido em `running` há mais de 20 min vira
`needs_review` (pode ter sido concluído na Caixa; conferir antes de reenviar); `session_lost` devolve o pedido à fila
sem contar tentativa; CPF que já tem cadastro nunca é alterado.

## Próximas implementações previstas

- Confirmar com o HTML real das telas do CAIXA Aqui: seta entre as partes do formulário, mensagem de bloqueio,
  mensagem depois de "Concluir Cadastro" e o diálogo de comprovante de renda (ver `robo-caixaaqui/README.md`).
- Enviar e-mail de sucesso/falha para o corretor.
