import { WhatsAppController } from './app/controllers/whatsapp.controller.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NoopAutomationClient } from './app/infra/automation/noop-automation.client.js';
import { ConsoleLogger } from './app/infra/logger/logger.js';
import { FormSubmissionHttpServer } from './app/infra/http/form-submission-http.server.js';
import { ChatRealtimeGateway } from './app/infra/http/chat-realtime.gateway.js';
import { OpenRouterCustomerRegistrationClient } from './app/infra/llm/openrouter-customer-registration.client.js';
import { CompositeQrCodePresenter } from './app/infra/qrcode/composite-qr-code.presenter.js';
import { TerminalQrCodePresenter } from './app/infra/qrcode/terminal-qr-code.presenter.js';
import { WebQrCodePresenter } from './app/infra/qrcode/web-qr-code.presenter.js';
import { CompositeStorageClient } from './app/infra/storage/composite-storage.client.js';
import { LocalFolderStorageClient } from './app/infra/storage/local-folder-storage.client.js';
import { SupabaseBrokerClientStore } from './app/infra/supabase/supabase-broker-client.store.js';
import { SupabaseEngineeringRequestStore } from './app/infra/supabase/supabase-engineering-request.store.js';
import { SupabaseOfficeStatsStore } from './app/infra/supabase/supabase-office-stats.store.js';
import { SupabaseProfileStore } from './app/infra/supabase/supabase-profile.store.js';
import { SupabaseProposalStore } from './app/infra/supabase/supabase-proposal.store.js';
import { PushHttpRoutes } from './app/infra/http/push-http.routes.js';
import { createServerKey, sendWebPush } from './app/infra/push/web-push.js';
import { SupabasePushStore } from './app/infra/supabase/supabase-push.store.js';
import { PushService, withPush } from './app/services/push.service.js';
import { SupabaseNotificationStore } from './app/infra/supabase/supabase-notification.store.js';
import { SupabaseCaixaRegistrationStore } from './app/infra/supabase/supabase-caixa-registration.store.js';
import { CaixaRegistrationHttpRoutes } from './app/infra/http/caixa-registration-http.routes.js';
import { CaixaAgreementLetterService } from './app/services/caixa-agreement-letter.service.js';
import { CaixaRegistrationService } from './app/services/caixa-registration.service.js';
import { CaixaRobotMachinesService } from './app/services/caixa-robot-machines.service.js';
import { CaixaRobotAccessService } from './app/services/caixa-robot-access.service.js';
import { SupabaseCaixaRobotAccessStore } from './app/infra/supabase/supabase-caixa-robot-access.store.js';
import { SupabaseCaixaRobotMachineStore } from './app/infra/supabase/supabase-caixa-robot-machine.store.js';
import { ItbiService } from './app/services/itbi.service.js';
import { LaudoConsultationService } from './app/services/laudo-consultation.service.js';
import { LaudoConsultationHttpRoutes } from './app/infra/http/laudo-consultation-http.routes.js';
import { MarketingHttpRoutes } from './app/infra/http/marketing-http.routes.js';
import { ProposalControlHttpRoutes } from './app/infra/http/proposal-control-http.routes.js';
import { SupabaseProposalControlStore } from './app/infra/supabase/supabase-proposal-control.store.js';
import { ProposalControlService } from './app/services/proposal-control.service.js';
import { Document } from './app/domain/entities/document.entity.js';
import { getFileExtension } from './app/utils/file-validator.js';
import { ItbiFolderService } from './app/services/itbi-folder.service.js';
import { ItbiFolderHttpRoutes } from './app/infra/http/itbi-folder-http.routes.js';
import { SupabaseItbiFolderStore } from './app/infra/supabase/supabase-itbi-folder.store.js';
import { NormativosHttpRoutes } from './app/infra/http/normativos-http.routes.js';
import { IncidentsHttpRoutes, deriveIncidentAgentKey } from './app/infra/http/incidents-http.routes.js';
import { SupabaseIncidentStore } from './app/infra/supabase/supabase-incident.store.js';
import { IncidentMonitorService } from './app/services/incident-monitor.service.js';
import { DatabaseCheckService } from './app/services/database-check.service.js';
import { SupabaseDatabaseStructureReader } from './app/infra/supabase/supabase-database-structure.reader.js';
import { IncidentReflexService } from './app/services/incident-reflex.service.js';
import { IncidentWeeklyReportService } from './app/services/incident-weekly-report.service.js';
import { SupabaseIncidentReflexStore } from './app/infra/supabase/supabase-incident-reflex.store.js';
import { OpenRouterEmbeddingsClient } from './app/infra/llm/openrouter-embeddings.client.js';
import { OpenRouterNormativoQueryRewriter } from './app/infra/llm/openrouter-normativo-query.rewriter.js';
import { extractNormativoText } from './app/infra/normativos/normativo-text-extractor.js';
import { SupabaseNormativoStore } from './app/infra/supabase/supabase-normativo.store.js';
import { NormativoKnowledgeService } from './app/services/normativo-knowledge.service.js';
import { SupabaseMarketingPropertyStore } from './app/infra/supabase/supabase-marketing-property.store.js';
import { MarketingPropertyService } from './app/services/marketing-property.service.js';
import { SupabaseLaudoConsultationStore, SupabaseSiopiCartorioStore } from './app/infra/supabase/supabase-laudo-consultation.store.js';
import { SupabaseChatStore } from './app/infra/supabase/supabase-chat.store.js';
import { SupabaseStorageClient } from './app/infra/supabase/supabase-storage.client.js';
import { SupabaseWhatsAppSessionStore } from './app/infra/supabase/supabase-whatsapp-session.store.js';
import { NoopOcrProvider } from './app/infra/ocr/noop-ocr.provider.js';
import { TesseractOcrProvider } from './app/infra/ocr/tesseract-ocr.provider.js';
import { BrazilianDocumentDataExtractor } from './app/services/brazilian-document-data-extractor.service.js';
import { BaileysClient } from './app/infra/whatsapp/baileys.client.js';
import { DocumentProcessingQueueService } from './app/services/document-processing-queue.service.js';
import { lookupViaCep } from './app/infra/http/viacep.client.js';
import { checkRegistrationCep } from './app/infra/http/correios-cep.js';
import { findCompanyOpening } from './app/infra/http/company-opening.client.js';
import { EffectusAssistantService } from './app/services/effectus-assistant.service.js';
import { BankStatementAverageService } from './app/services/bank-statement-average.service.js';
import { OpenRouterBankStatementReader } from './app/infra/llm/openrouter-bank-statement.reader.js';
import { FileService } from './app/services/file.service.js';
import { GmailSmtpEmailService } from './app/services/gmail-smtp-email.service.js';
import { ProposalEmailReplySyncService } from './app/services/proposal-email-reply-sync.service.js';
import { ChatService } from './app/services/chat.service.js';
import { NotificationService } from './app/services/notification.service.js';
import { RemittanceSessionService } from './app/services/remittance-session.service.js';
import { OneDriveService } from './app/services/onedrive.service.js';
import { WhatsAppService } from './app/services/whatsapp.service.js';
import { GenerateCustomerRegistrationReportUseCase } from './app/use-cases/generate-customer-registration-report.usecase.js';
import { ProcessAdditionalInfoUseCase } from './app/use-cases/process-additional-info.usecase.js';
import { ExtractDocumentInfoUseCase } from './app/use-cases/extract-document-info.usecase.js';
import { OpenRouterAgreementLetterClassifier } from './app/infra/llm/openrouter-agreement-letter.classifier.js';
import { OpenRouterSimulationReader } from './app/infra/llm/openrouter-simulation.reader.js';
import { ProcessIncomingDocumentUseCase } from './app/use-cases/process-incoming-document.usecase.js';
import { ProcessFormSubmissionUseCase } from './app/use-cases/process-form-submission.usecase.js';
import { ProcessEngineeringRequestUseCase } from './app/use-cases/process-engineering-request.usecase.js';
import { RegisterDocumentUseCase } from './app/use-cases/register-document.usecase.js';
import { env } from './config/env.js';
import { CallerIdentityService, onBodyMismatch, supabaseTokenVerifier } from './app/infra/http/caller-identity.js';
import { SecurityWatchService } from './app/services/security-watch.service.js';
import { RateLimiter } from './app/infra/http/http-protection.js';

export function buildApp(): WhatsAppController {
  const logger = new ConsoleLogger();
  const storageProvider = buildStorageProvider(logger);
  logger.info('Storage configurado', {
    provider: env.storageProvider,
    bucket: env.supabaseBucket,
    folder: env.supabaseFolder,
    localMirrorEnabled: env.localDocumentsMirrorEnabled,
  });
  const webQrCodePresenter = new WebQrCodePresenter(
    {
      port: env.qrCodeWebPort,
      frontendDir: pathFromRoot('frontend'),
      loadDocuments: hasListDocuments(storageProvider)
        ? () => storageProvider.listDocuments()
        : undefined,
    },
    logger,
  );
  webQrCodePresenter.start();
  const qrCodePresenter = new CompositeQrCodePresenter([
    new TerminalQrCodePresenter(),
    webQrCodePresenter,
  ]);
  const whatsAppSessionStore =
    env.supabaseUrl && env.supabaseServiceRoleKey
      ? new SupabaseWhatsAppSessionStore(
          {
            url: env.supabaseUrl,
            serviceRoleKey: env.supabaseServiceRoleKey,
            bucket: env.supabaseBucket,
            path: `${env.supabaseFolder.replace(/^\/+|\/+$/g, '')}/_session/baileys-auth.json`,
          },
          logger,
        )
      : undefined;

  const messagingProvider = new BaileysClient(
    {
      sessionDir: env.whatsappSessionDir,
      allowedChatName: env.whatsappAllowedChatName,
      allowedChatId: env.whatsappAllowedChatId,
      sessionStore: whatsAppSessionStore,
    },
    logger,
    qrCodePresenter,
    webQrCodePresenter,
  );

  const fileService = new FileService(env.tempDir);
  const oneDriveService = new OneDriveService(storageProvider);
  const documentDataExtractor = new BrazilianDocumentDataExtractor();
  const extractDocumentInfo =
    env.ocrProvider === 'tesseract'
      ? new ExtractDocumentInfoUseCase(
          new TesseractOcrProvider(env.ocrLanguage, logger),
          logger,
        )
      : new ExtractDocumentInfoUseCase(
          new NoopOcrProvider(),
          logger,
        );
  const whatsAppService = new WhatsAppService(messagingProvider);
  const brokerClientStore = new SupabaseBrokerClientStore({
    url: env.supabaseUrl,
    serviceRoleKey: env.supabaseServiceRoleKey,
  });
  const profileStore = new SupabaseProfileStore({
    url: env.supabaseUrl,
    serviceRoleKey: env.supabaseServiceRoleKey,
  });
  const proposalStore = new SupabaseProposalStore({
    url: env.supabaseUrl,
    serviceRoleKey: env.supabaseServiceRoleKey,
  });
  const engineeringRequestStore = new SupabaseEngineeringRequestStore({
    url: env.supabaseUrl,
    serviceRoleKey: env.supabaseServiceRoleKey,
  });
  const notificationStore = new SupabaseNotificationStore({
    url: env.supabaseUrl,
    serviceRoleKey: env.supabaseServiceRoleKey,
  });
  const chatStore = new SupabaseChatStore({
    url: env.supabaseUrl,
    serviceRoleKey: env.supabaseServiceRoleKey,
  });
  const pushService = new PushService(
    new SupabasePushStore({ url: env.supabaseUrl, serviceRoleKey: env.supabaseServiceRoleKey }),
    profileStore,
    // O padrão pede um contato de quem envia: vai o endereço público do site.
    (device, text, key) => sendWebPush(device, text, key, 'https://effectuscb.com'),
    createServerKey,
    logger,
  );
  const notificationService = new NotificationService(withPush(notificationStore, pushService));
  const chatService = new ChatService(chatStore, notificationService);
  const gmailSmtpEmailService = new GmailSmtpEmailService({
    user: env.gmailSmtpUser,
    appPassword: env.gmailSmtpAppPassword,
  });
  const proposalEmailReplySyncService = new ProposalEmailReplySyncService({
    user: env.gmailSmtpUser,
    appPassword: env.gmailSmtpAppPassword,
    supabaseUrl: env.supabaseUrl,
    serviceRoleKey: env.supabaseServiceRoleKey,
  }, proposalStore, logger, notificationService, storageProvider);
  proposalEmailReplySyncService.start();
  const chatRealtimeGateway = new ChatRealtimeGateway(
    {
      apiKey: env.formSubmissionApiKey,
    },
    logger,
  );
  const customerRegistrationExtractor = new OpenRouterCustomerRegistrationClient(
    {
      apiKey: env.openRouterApiKey,
      model: env.openRouterModel,
      fallbackModel: env.openRouterFallbackModel,
      baseUrl: env.openRouterBaseUrl,
    },
    logger,
  );
  const generateCustomerRegistrationReport =
    new GenerateCustomerRegistrationReportUseCase(
      fileService,
      oneDriveService,
      documentDataExtractor,
      logger,
      customerRegistrationExtractor,
      webQrCodePresenter,
      lookupViaCep,
    );
  const caixaAgreementLetter = new CaixaAgreementLetterService(
    proposalStore,
    oneDriveService,
    gmailSmtpEmailService,
    proposalEmailReplySyncService,
    notificationService,
    logger,
    extractDocumentInfo,
    new OpenRouterAgreementLetterClassifier(
      {
        apiKey: env.openRouterApiKey,
        model: env.openRouterModel,
        baseUrl: env.openRouterBaseUrl,
      },
      logger,
    ),
  );
  const caixaRegistrationStore = new SupabaseCaixaRegistrationStore({
    url: env.supabaseUrl,
    serviceRoleKey: env.supabaseServiceRoleKey,
  });
  const caixaRegistrationService = new CaixaRegistrationService(
    {
      enabled: env.caixaRobotEnabled,
      defaults: {
        agencyUf: env.caixaDefaultAgencyUf,
        agencyCity: env.caixaDefaultAgencyCity,
        agencyCode: env.caixaDefaultAgencyCode,
      },
      robotOfflineAfterMs: 3 * 60 * 1000,
      runningTimeoutMs: 20 * 60 * 1000,
    },
    caixaRegistrationStore,
    proposalStore,
    oneDriveService,
    extractDocumentInfo,
    generateCustomerRegistrationReport,
    notificationService,
    logger,
    caixaAgreementLetter,
    checkRegistrationCep,
    new OpenRouterSimulationReader(
      {
        apiKey: env.openRouterApiKey,
        model: env.openRouterLightModel,
        fallbackModel: env.openRouterModel,
        baseUrl: env.openRouterBaseUrl,
      },
      logger,
    ),
    findCompanyOpening,
  );
  // Agência respondeu "Desbloquear cadastro" dizendo que desbloqueou: volta para Em análise e tenta de novo.
  proposalEmailReplySyncService.setReplyListener((reply) => caixaRegistrationService.handleAgencyReply(reply));
  // Leitura de documentos que o reinício do servidor interrompeu: começa de novo.
  void caixaRegistrationService.resumeInterruptedExtractions();
  const caixaRegistrationRoutes = new CaixaRegistrationHttpRoutes(
    {
      robotApiKey: env.caixaRobotApiKey,
      maxBodyBytes: 15 * 1024 * 1024,
    },
    caixaRegistrationService,
    profileStore,
    proposalStore,
    logger,
    new CaixaRobotMachinesService(
      new SupabaseCaixaRobotMachineStore({ url: env.supabaseUrl, serviceRoleKey: env.supabaseServiceRoleKey }),
      logger,
    ),
  );
  // "Adicionar computador": instalador e chave própria de cada computador com o robô.
  caixaRegistrationRoutes.setRobotAccess(
    new CaixaRobotAccessService(
      new SupabaseCaixaRobotAccessStore({ url: env.supabaseUrl, serviceRoleKey: env.supabaseServiceRoleKey }),
      () => readFile(path.resolve('instalador-robo', 'Instalar-Robo-CAIXA.bat'), 'utf8'),
      logger,
    ),
    (name) =>
      notificationService.notifyAdminsAboutFailures({
        title: `Robô CAIXA instalado: ${name}`,
        message: `O robô foi instalado em ${name} e está em espera. Para usar, escolha esse computador em Propostas → "Entrar no CAIXA Aqui". Se você não reconhece, cancele o acesso na mesma janela.`,
      }),
  );
  caixaRegistrationRoutes.setEmailActivity(() => proposalEmailReplySyncService.activity());
  const itbiService = new ItbiService(proposalStore, oneDriveService, caixaRegistrationStore, logger);
  caixaRegistrationRoutes.setItbi(itbiService);
  // Pasta do ITBI: junta e confere os documentos que o escritório manda para a prefeitura.
  caixaRegistrationRoutes.setItbiFolder(
    new ItbiFolderHttpRoutes(
      new ItbiFolderService(
        itbiService,
        proposalStore,
        new SupabaseItbiFolderStore({ url: env.supabaseUrl, serviceRoleKey: env.supabaseServiceRoleKey }),
        oneDriveService,
        async (buffer, filename) => {
          const document = new Document(filename, getFileExtension(filename), buffer, 'effectus-site', new Date());
          return (await extractDocumentInfo.execute({ document, filename }))?.text ?? '';
        },
        logger,
      ),
      profileStore,
      logger,
      256 * 1024,
    ),
  );
  const officeStatsStore = new SupabaseOfficeStatsStore({
    url: env.supabaseUrl,
    serviceRoleKey: env.supabaseServiceRoleKey,
  });
  caixaRegistrationRoutes.setOfficeStats(() => officeStatsStore.get());
  // Falhas do sistema: o monitor registra com as provas (fase 1 do agente de triagem).
  const incidentStore = new SupabaseIncidentStore({ url: env.supabaseUrl, serviceRoleKey: env.supabaseServiceRoleKey });
  const incidentMonitor = new IncidentMonitorService(
    incidentStore,
    caixaRegistrationStore,
    notificationService,
    logger,
    () => proposalEmailReplySyncService.activity(),
  );
  // Fase 4: reflexos (falhas que o escritório sempre ignora) e relatório da semana.
  const incidentReflexStore = new SupabaseIncidentReflexStore({
    url: env.supabaseUrl,
    serviceRoleKey: env.supabaseServiceRoleKey,
  });
  const incidentReflexes = new IncidentReflexService(incidentReflexStore, incidentStore, notificationService, logger);
  const incidentWeeklyReport = new IncidentWeeklyReportService(
    incidentStore,
    incidentReflexStore,
    notificationService,
    logger,
  );
  incidentMonitor.setHooks({
    reflexes: incidentReflexes,
    weeklyReport: incidentWeeklyReport,
    database: new DatabaseCheckService(
      new SupabaseDatabaseStructureReader({ url: env.supabaseUrl, serviceRoleKey: env.supabaseServiceRoleKey }),
      logger,
    ),
  });
  incidentMonitor.start();
  // Segurança (fase A): confere o token do Supabase que o site manda; sem token ainda passa.
  const callerIdentity = new CallerIdentityService(
    supabaseTokenVerifier({ url: env.supabaseUrl, serviceRoleKey: env.supabaseServiceRoleKey }),
    logger,
  );
  const incidentRoutes =
    new IncidentsHttpRoutes(incidentStore, () => incidentMonitor.scan(), profileStore, logger, {
      agentApiKey: env.incidentAgentApiKey || deriveIncidentAgentKey(env.caixaRobotApiKey),
      caixa: caixaRegistrationService,
      notifyProposal: (incident) =>
        notificationService.notifyAdminsAboutIncident({
          ...incident,
          title: `correção proposta — ${incident.title}`,
          message: incident.suggestion
            ? `Sugestão para aplicar: ${incident.suggestion.reason}`
            : incident.prUrl
              ? 'PR aberto com a correção, esperando merge.'
              : incident.diagnosis ?? '',
        }),
    }, { reflexes: incidentReflexes, report: incidentWeeklyReport });
  const rateLimiter = new RateLimiter();
  incidentRoutes.setSecurityReport(() => ({ ...callerIdentity.report(), protection: rateLimiter.report() }));
  // Agente de segurança (fase 3): bloco de segurança no relatório de segunda.
  incidentWeeklyReport.setSecuritySnapshot(() => {
    const identity = callerIdentity.report();
    const protection = rateLimiter.report();
    return {
      since: identity.since,
      logins: identity.counts,
      blockedTotal: protection.blockedTotal,
      blockedNow: protection.blockedNow.length,
      refusedOrigins: protection.refusedOrigins.length,
      lastAgentAt: incidentRoutes.securityAgentLastSeen(),
    };
  });
  chatRealtimeGateway.setCallerIdentity(callerIdentity);
  // Agente de segurança (fase 1): vigia do servidor; alertas em Falhas do sistema + sino.
  const securityWatch = new SecurityWatchService(
    incidentStore,
    notificationService,
    profileStore,
    () => notificationStore.listUserIdsByRole('admin'),
    logger,
  );
  callerIdentity.setListener(securityWatch);
  onBodyMismatch((input) => void securityWatch.onImpersonation(input));
  incidentRoutes.setSecurityActivity(() => securityWatch.activity());
  incidentRoutes.setSecurityTools(securityWatch);
  securityWatch.start();
  rateLimiter.setOnBlock((input) => void securityWatch.onRateBlocked(input));
  setInterval(() => rateLimiter.prune(), 10 * 60_000).unref();
  caixaRegistrationRoutes.setIncidents(incidentRoutes);
  const normativoKnowledge = new NormativoKnowledgeService(
    new SupabaseNormativoStore({ url: env.supabaseUrl, serviceRoleKey: env.supabaseServiceRoleKey }),
    new OpenRouterEmbeddingsClient({ apiKey: env.openRouterApiKey, baseUrl: env.openRouterBaseUrl }),
    extractNormativoText,
    new OpenRouterNormativoQueryRewriter({
      apiKey: env.openRouterApiKey,
      baseUrl: env.openRouterBaseUrl,
      model: env.openRouterLightModel,
      fallbackModel: env.openRouterModel,
    }),
  );
  caixaRegistrationRoutes.setNormativos(
    new NormativosHttpRoutes(normativoKnowledge, profileStore, logger, 40 * 1024 * 1024),
  );
  // Controle de clientes e de usados; pede matrícula nova ao corretor 5 dias antes de vencer.
  const proposalControl = new ProposalControlService(
    new SupabaseProposalControlStore({ url: env.supabaseUrl, serviceRoleKey: env.supabaseServiceRoleKey }),
    proposalStore,
    notificationService,
    logger,
    async ({ filename, storageLocation }) => {
      const buffer = await oneDriveService.download(storageLocation);
      return extractDocumentInfo.readEnds(new Document(filename, getFileExtension(filename), buffer, 'effectus-site', new Date()), filename);
    },
  );
  proposalControl.start();
  caixaRegistrationRoutes.setProposalControl(
    new ProposalControlHttpRoutes(proposalControl, profileStore, logger, 2 * 1024 * 1024),
  );
  caixaRegistrationRoutes.setMarketing(
    new MarketingHttpRoutes(
      new MarketingPropertyService(
        new SupabaseMarketingPropertyStore({ url: env.supabaseUrl, serviceRoleKey: env.supabaseServiceRoleKey }),
        oneDriveService,
      ),
      profileStore,
      logger,
      15 * 1024 * 1024,
    ),
  );
  caixaRegistrationRoutes.setLaudo(
    new LaudoConsultationHttpRoutes(
      new LaudoConsultationService(
        { runningTimeoutMs: 10 * 60 * 1000, robotOfflineAfterMs: 3 * 60 * 1000, maxAttempts: 3 },
        new SupabaseLaudoConsultationStore({ url: env.supabaseUrl, serviceRoleKey: env.supabaseServiceRoleKey }),
        oneDriveService,
        logger,
        undefined,
        new SupabaseSiopiCartorioStore({ url: env.supabaseUrl, serviceRoleKey: env.supabaseServiceRoleKey }),
      ),
      profileStore,
      logger,
      15 * 1024 * 1024,
    ),
  );
  const processFormSubmission = new ProcessFormSubmissionUseCase(
    oneDriveService,
    brokerClientStore,
    proposalStore,
    whatsAppService,
    logger,
    caixaRegistrationService,
  );
  const processEngineeringRequest = new ProcessEngineeringRequestUseCase(
    oneDriveService,
    engineeringRequestStore,
    whatsAppService,
    logger,
    notificationService,
  );
  const effectusAssistantService = new EffectusAssistantService(
    {
      apiKey: env.openRouterApiKey,
      model: env.openRouterModel,
      baseUrl: env.openRouterBaseUrl,
      policyFilePath: pathFromWorkspaceRoot('docs/effectus-assistant-policy.md'),
    },
    logger,
    new BankStatementAverageService(
      proposalStore,
      oneDriveService,
      extractDocumentInfo,
      new OpenRouterBankStatementReader(
        {
          apiKey: env.openRouterApiKey,
          model: env.openRouterLightModel,
          fallbackModel: env.openRouterModel,
          baseUrl: env.openRouterBaseUrl,
        },
        logger,
      ),
      logger,
    ),
    {
      search: (question) => normativoKnowledge.search(question),
      isAdmin: async (userId) => {
        const profile = await profileStore.getById(userId);
        return Boolean(profile?.isAdmin && profile.isActive);
      },
    },
  );
  caixaRegistrationRoutes.setAssistantActivity(() => effectusAssistantService.activity());
  const formSubmissionServer = new FormSubmissionHttpServer(
    {
      port: env.formSubmissionHttpPort,
      maxBodyBytes: env.formSubmissionMaxBodyMb * 1024 * 1024,
      apiKey: env.formSubmissionApiKey,
      effectusAppBaseUrl: env.effectusAppBaseUrl,
    },
    processFormSubmission,
    processEngineeringRequest,
    engineeringRequestStore,
    profileStore,
    proposalStore,
    oneDriveService,
    chatService,
    notificationService,
    effectusAssistantService,
    chatRealtimeGateway,
    whatsAppService,
    webQrCodePresenter,
    gmailSmtpEmailService,
    proposalEmailReplySyncService,
    logger,
    caixaRegistrationRoutes,
    caixaAgreementLetter,
    caixaRegistrationService,
    callerIdentity,
  );
  formSubmissionServer.setSecurityWatch(securityWatch);
  formSubmissionServer.setRateLimiter(rateLimiter);
  formSubmissionServer.setPush(new PushHttpRoutes(pushService, logger));
  formSubmissionServer.start();
  const remittanceSessionService = new RemittanceSessionService();
  const processIncomingDocument = new ProcessIncomingDocumentUseCase(
    fileService,
    oneDriveService,
    logger,
    remittanceSessionService,
    webQrCodePresenter,
    extractDocumentInfo,
  );
  const processAdditionalInfo = new ProcessAdditionalInfoUseCase(
    fileService,
    oneDriveService,
    logger,
    webQrCodePresenter,
  );
  const processingQueue = new DocumentProcessingQueueService(
    env.documentProcessingConcurrency,
    async (message) => {
      try {
        if (message.hasMedia) {
          await processIncomingDocument.execute(message);
          return;
        }

        await processAdditionalInfo.execute(message);
      } catch (error) {
        logger.error('Erro ao processar mensagem recebida', {
          messageId: message.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  );

  new RegisterDocumentUseCase(new NoopAutomationClient(), logger);

  const controller = new WhatsAppController(
    whatsAppService,
    processIncomingDocument,
    processAdditionalInfo,
    logger,
    processingQueue,
    remittanceSessionService,
    generateCustomerRegistrationReport,
  );

  return controller;
}

function buildStorageProvider(logger: ConsoleLogger) {
  const supabaseStorage = new SupabaseStorageClient({
    url: env.supabaseUrl,
    serviceRoleKey: env.supabaseServiceRoleKey,
    bucket: env.supabaseBucket,
    folder: env.supabaseFolder,
  }, logger);

  if (!env.localDocumentsMirrorEnabled) {
    return supabaseStorage;
  }

  return new CompositeStorageClient(supabaseStorage, [
    new LocalFolderStorageClient({
      rootDir: env.localDocumentsRoot,
    }),
  ]);

  /*
   * Fluxo OneDrive pausado temporariamente.
   *
   * if (env.storageProvider === 'onedrive' || env.oneDriveProvider === 'graph') {
   *   return new OneDriveClient({
   *     tenantId: env.oneDriveTenantId,
   *     clientId: env.oneDriveClientId,
   *     clientSecret: env.oneDriveClientSecret,
   *     refreshToken: env.oneDriveRefreshToken,
   *     folder: env.oneDriveFolder,
   *   });
   * }
   *
   * return new MockOneDriveClient(env.oneDriveFolder);
   */
}

function pathFromRoot(relativePath: string): string {
  return fileURLToPath(new URL(`../${relativePath}`, import.meta.url));
}

function pathFromWorkspaceRoot(relativePath: string): string {
  return fileURLToPath(new URL(`../../${relativePath}`, import.meta.url));
}

function hasListDocuments(
  storageProvider: ReturnType<typeof buildStorageProvider>,
): storageProvider is ReturnType<typeof buildStorageProvider> & {
  listDocuments: SupabaseStorageClient['listDocuments'];
} {
  return 'listDocuments' in storageProvider;
}
