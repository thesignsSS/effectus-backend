import dotenv from 'dotenv';

dotenv.config();

type OneDriveProviderMode = 'mock' | 'graph';
type StorageProviderMode = 'mock' | 'onedrive' | 'supabase';
type OcrProviderMode = 'disabled' | 'tesseract';

export interface Env {
  nodeEnv: string;
  effectusAppBaseUrl?: string;
  whatsappSessionDir: string;
  whatsappAllowedChatName: string;
  whatsappAllowedChatId?: string;
  qrCodeWebPort: number;
  formSubmissionHttpPort: number;
  formSubmissionMaxBodyMb: number;
  formSubmissionApiKey?: string;
  documentProcessingConcurrency: number;
  storageProvider: StorageProviderMode;
  oneDriveProvider: OneDriveProviderMode;
  oneDriveTenantId?: string;
  oneDriveClientId?: string;
  oneDriveClientSecret?: string;
  oneDriveRefreshToken?: string;
  oneDriveRedirectUri: string;
  oneDriveFolder: string;
  supabaseUrl?: string;
  supabaseServiceRoleKey?: string;
  supabaseBucket: string;
  supabaseFolder: string;
  localDocumentsRoot: string;
  localDocumentsMirrorEnabled: boolean;
  ocrProvider: OcrProviderMode;
  ocrLanguage: string;
  openRouterApiKey?: string;
  openRouterModel: string;
  openRouterFallbackModel: string;
  openRouterLightModel: string;
  openRouterBaseUrl: string;
  caixaRobotEnabled: boolean;
  caixaRobotApiKey?: string;
  /** Chave do agente de triagem de falhas (só lê falhas e escreve diagnóstico). */
  incidentAgentApiKey?: string;
  caixaDefaultAgencyUf?: string;
  caixaDefaultAgencyCity?: string;
  caixaDefaultAgencyCode?: string;
  gmailSmtpUser?: string;
  gmailSmtpAppPassword?: string;
  tempDir: string;
}

const oneDriveProvider = (process.env.ONEDRIVE_PROVIDER ?? 'mock') as OneDriveProviderMode;
const storageProvider = (process.env.STORAGE_PROVIDER ?? 'supabase') as StorageProviderMode;

export const env: Env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  effectusAppBaseUrl: process.env.EFFECTUS_APP_BASE_URL,
  whatsappSessionDir: process.env.WHATSAPP_SESSION_DIR ?? 'auth/whatsapp',
  whatsappAllowedChatName: process.env.WHATSAPP_ALLOWED_CHAT_NAME ?? 'docs_bot',
  whatsappAllowedChatId: process.env.WHATSAPP_ALLOWED_CHAT_ID,
  qrCodeWebPort: Number(3334),
  formSubmissionHttpPort: Number(3335),
  formSubmissionMaxBodyMb: Number(process.env.FORM_SUBMISSION_MAX_BODY_MB ?? 50),
  formSubmissionApiKey: process.env.FORM_SUBMISSION_API_KEY,
  documentProcessingConcurrency: Math.max(
    1,
    Number(process.env.DOCUMENT_PROCESSING_CONCURRENCY ?? 1),
  ),
  storageProvider,
  oneDriveProvider,
  oneDriveTenantId: process.env.ONEDRIVE_TENANT_ID,
  oneDriveClientId: process.env.ONEDRIVE_CLIENT_ID,
  oneDriveClientSecret: process.env.ONEDRIVE_CLIENT_SECRET,
  oneDriveRefreshToken: process.env.ONEDRIVE_REFRESH_TOKEN,
  oneDriveRedirectUri:
    process.env.ONEDRIVE_REDIRECT_URI ??
    'http://localhost:3333/auth/onedrive/callback',
  oneDriveFolder: process.env.ONEDRIVE_FOLDER ?? '/docs',
  supabaseUrl: process.env.SUPABASE_URL,
  supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  supabaseBucket: process.env.SUPABASE_BUCKET ?? 'docs-bot',
  supabaseFolder: process.env.SUPABASE_FOLDER ?? 'whatsapp',
  localDocumentsRoot: process.env.LOCAL_DOCUMENTS_ROOT ?? '/app/docs',
  localDocumentsMirrorEnabled:
    (process.env.LOCAL_DOCUMENTS_MIRROR_ENABLED ?? 'false').toLowerCase() !== 'false',
  ocrProvider: (process.env.OCR_PROVIDER ?? 'disabled') as OcrProviderMode,
  ocrLanguage: process.env.OCR_LANGUAGE ?? 'por',
  openRouterApiKey: process.env.OPENROUTER_API_KEY,
  openRouterModel:
    process.env.OPENROUTER_MODEL ?? 'google/gemini-3.8-flash',
  openRouterFallbackModel: process.env.OPENROUTER_FALLBACK_MODEL ?? 'openai/gpt-4.1-mini',
  /**
   * Modelo mais barato (cerca de 1/3 do preço) para o que trabalha em cima de texto já
   * lido: simulação, extrato e busca nos normativos. Leitura do cadastro, carta de
   * cancelamento, filiação e endereço ficam no openRouterModel. Falhou: usa o principal.
   */
  openRouterLightModel: process.env.OPENROUTER_LIGHT_MODEL ?? 'google/gemini-3.1-flash-lite',
  openRouterBaseUrl:
    process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1',
  caixaRobotEnabled:
    (process.env.CAIXA_ROBOT_ENABLED ?? 'false').toLowerCase() === 'true',
  caixaRobotApiKey: process.env.CAIXA_ROBOT_API_KEY,
  incidentAgentApiKey: process.env.INCIDENT_AGENT_API_KEY,
  caixaDefaultAgencyUf: process.env.CAIXA_DEFAULT_AGENCY_UF,
  caixaDefaultAgencyCity: process.env.CAIXA_DEFAULT_AGENCY_CITY,
  caixaDefaultAgencyCode: process.env.CAIXA_DEFAULT_AGENCY_CODE,
  gmailSmtpUser: process.env.GMAIL_SMTP_USER,
  gmailSmtpAppPassword: process.env.GMAIL_SMTP_APP_PASSWORD,
  tempDir: process.env.TEMP_DIR ?? 'tmp/uploads',
};
