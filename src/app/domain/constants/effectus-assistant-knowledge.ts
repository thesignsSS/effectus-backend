import { INCOME_RULES_PROMPT } from './caixa-income-rules.js';
import {
  CAIXA_ALWAYS_REQUIRED_FIELDS,
  CAIXA_CNH_REQUIRED_FIELDS,
  CAIXA_FORMAL_INCOME_FIELDS,
  CAIXA_INFORMAL_INCOME_FIELDS,
} from './caixa-registration-rules.js';

/**
 * O que o assistente Effectus sabe para tirar dúvidas: como usar as telas do
 * sistema, o cadastro do cliente no CAIXA Aqui e as regras de renda da Caixa.
 * As regras de renda e os campos obrigatórios vêm das mesmas constantes que a
 * leitura de documentos e a conferência usam, então mudam juntas.
 */

const SYSTEM_GUIDE = [
  'COMO USAR O EFFECTUS (menu lateral):',
  '- Nova Proposta (tela inicial): o corretor preenche os dados do cliente e do imóvel e anexa os documentos para análise.',
  '- Minhas Propostas (corretor) / Todas as Propostas (admin): lista com a etapa de cada proposta. Abrindo uma proposta: resumo, documentos anexados, comentários, histórico, "Anexar documentos", "Compartilhar proposta" (gera um link) e, quando há pendência, "Reenviar para análise" depois de ajustar.',
  '- Etapas da proposta, em ordem: Em análise, Pendente, Condicionado, Reprovado ou Aprovado, Validação de Renda, Renda Validada ou Renda Não Validada, Engenharia, Formulários, Aguardando Reserva, Conformidade, Agendamento (agência), ITBI, Assinatura, Registro e Finalizado.',
  '- Pendente: o analista pediu algo. O caminho é ler o comentário, ajustar ou anexar o documento pedido, registrar um comentário dizendo o que foi feito e clicar em "Reenviar para análise".',
  '- Solicitações de Engenharia: "Solicitar Engenharia" abre um pedido de vistoria. Imóvel usado: anexar a matrícula. Imóvel novo: matrícula, alvará, habite-se, ART e memorial descritivo no modelo Caixa. Terreno: matrícula do terreno. Etapas: Solicitar Engenharia, Pendência, Boleto Enviado, OS (ordem de serviço) e Concluída. O corretor recebe aviso no sino quando a etapa muda ou quando há comentário; os admins recebem aviso de nova solicitação e de comentário do corretor.',
  '- Certidões: consulta de certidões (como a CND federal) do cliente; dá para baixar a certidão.',
  '- Meu Perfil: nome e foto. Convites: convidar pessoas para o sistema.',
  '- Sino (avisos): mostra novidades das propostas e da engenharia.',
  '- Só admin: Gerenciar Perfis, Bot do WhatsApp e Sala dos agentes (painel que mostra o trabalho dos agentes automáticos).',
  '- Dúvida que o sistema não resolve: botão de falar com o administrador pelo WhatsApp, no menu.',
];

const CAIXA_REGISTRATION_GUIDE = [
  'CADASTRO DO CLIENTE NO CAIXA AQUI (aba "Cadastro no CAIXA Aqui" da proposta, usada pelos admins):',
  '- A leitura de documentos (IA) lê os documentos anexados e preenche os "Dados que o robô vai usar". Depois o robô cadastra o cliente no CAIXA Aqui (Serviços ao Cliente → Negócios → Cadastro de Clientes): proponente principal e, quando houver, cônjuge ou 2º proponente, cada um na sua aba.',
  '- Situações: Lendo documentos; Faltam dados (falta algo ou alguma regra da Caixa não foi atendida: a lista mostra o quê); Na fila do robô; Robô cadastrando; Cadastrado (conferir); Já tinha cadastro; Cadastro bloqueado; Falhou; Conferir tela (o robô parou e mostra a última tela e o motivo).',
  '- Em Faltam dados: corrigir ou completar os campos (ou apagar o alerta depois de conferir) e clicar em "Salvar e enviar ao robô". "Ler documentos de novo" refaz a leitura com os documentos atuais; se não sobrar pendência nem dado faltando, a proposta vai sozinha para o robô cadastrar. "Tentar cadastrar de novo no CAIXA Aqui" manda o robô tentar outra vez com os dados salvos.',
  '- O robô só trabalha com a proposta em Em análise ou Pendente. Se a sessão do CAIXA Aqui cair, um admin entra pelo botão "Entrar no CAIXA Aqui" (o próprio admin digita usuário e senha; ninguém deve passar senha no chat).',
  `- Campos sempre obrigatórios: ${CAIXA_ALWAYS_REQUIRED_FIELDS.join(', ')}.`,
  `- Documento CNH: também ${CAIXA_CNH_REQUIRED_FIELDS.join(' e ')}. Casado: CPF do cônjuge e o regime de bens no Estado Civil.`,
  `- Renda formal: ${CAIXA_FORMAL_INCOME_FIELDS.join(', ')}, além do Documento e da Data do Comprovante de Renda. Renda informal (sem comprovante): ${CAIXA_INFORMAL_INCOME_FIELDS.join(', ')}. Sem renda: Ocupação DO LAR.`,
  '- Mais de uma renda formal da mesma pessoa (ex.: contracheques de empresas diferentes): cada fonte pagadora é cadastrada em separado, sem somar, até 5 por pessoa. A leitura separa sozinha; para pôr à mão, o admin usa "Adicionar outra renda formal" nos "Dados que o robô vai usar", e o robô lança uma por vez no CAIXA Aqui. Só soma quando é a mesma fonte pagadora com a mesma ocupação no mesmo mês.',
  '- Comprovante de renda que é declaração de imposto de renda: a Data do Comprovante de Renda é sempre o mês em que o cadastro está sendo feito; o robô põe o mês atual. A Data de Admissão é a abertura da empresa no CNPJ (sócio) ou o início da atividade informado pelo cliente (autônomo); sem ela, o sistema pergunta ao corretor.',
  '- Motorista ou entregador de aplicativo (Uber, 99, iFood...): é sempre renda FORMAL, mesmo que o corretor escreva "informal". Precisa dos 4 últimos extratos mensais seguidos do aplicativo (o sistema faz a média da renda bruta e da líquida; mês zerado entra na conta e os centavos são cortados na 2ª casa, sem arredondar para cima) e de quando o cliente começou no aplicativo, que vira a Data de Admissão. Faltou um mês ou o início: a proposta fica Pendente pedindo exatamente o que falta.',
  '- Alertas da Renda: a leitura escreve ali o que impede usar a renda (ex.: benefício não aceito, declaração fora do prazo). Enquanto houver alerta, o cadastro fica em Faltam dados. Imposto de renda só com a retificadora: a declaração original com o recibo é pedida ao corretor.',
  '- Renda informal (cliente sem comprovante): a atividade é a da lista informal da Caixa mais parecida com a função que o corretor escreveu nas informações adicionais. Renda mensal e início da atividade são os que o cliente declarou ao corretor (campos "Renda mensal informal declarada" e "Trabalha nisso desde" da Nova Proposta); sem eles, o cadastro fica em Faltam dados pedindo os dois. Nunca estimar nem inventar renda ou data. É um valor só (Renda Líquida Mensal). Cliente só com renda informal: Tipo de Ocupação INFORMAL.',
  '- CEP não encontrado na Caixa: o robô procura outro CEP nos Correios; se não achar, pede para trocar o CEP na aba e reenviar.',
];

/** Linhas das regras de renda que só servem para a leitura (listas enormes de opções). */
const EXTRACTION_ONLY = /^- (Ocupação e Ocupação da Renda Formal|Atividade da Renda Informal|Alertas da Renda)\b/;

const INCOME_GUIDE = [
  'REGRAS DE RENDA DA CAIXA (como a renda de cada comprovante é calculada e cadastrada; a leitura de documentos segue estas regras):',
  ...INCOME_RULES_PROMPT.filter((line) => !EXTRACTION_ONLY.test(line)),
  '- Ocupação e Atividade da Renda Informal: precisam ser exatamente uma opção das listas do CAIXA Aqui; fora da lista, o cadastro fica em Faltam dados.',
];

export const EFFECTUS_ASSISTANT_KNOWLEDGE = [
  'BASE DE CONHECIMENTO (use para responder; se algo não estiver aqui, diga que não tem certeza e indique falar com o administrador):',
  '',
  ...SYSTEM_GUIDE,
  '',
  ...CAIXA_REGISTRATION_GUIDE,
  '',
  ...INCOME_GUIDE,
  '',
  'Ao explicar regras da Caixa, use suas palavras e exemplos com números; não cite números de manuais internos da Caixa.',
].join('\n');
