import 'dotenv/config';

export const ROBOT_VERSION = '0.1.0';

export { CAIXA_BASE_URL, CAIXA_CADASTRO_URL } from './caixa-urls.js';

function required(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`Configure ${name} no arquivo .env (veja .env.example).`);
  }

  return value;
}

export const config = {
  apiUrl: required('EFFECTUS_API_URL').replace(/\/+$/, ''),
  robotKey: required('CAIXA_ROBOT_API_KEY'),
  dryRun: (process.env.DRY_RUN ?? 'true').toLowerCase() !== 'false',
  pollMs: Math.max(5, Number(process.env.POLL_SECONDS ?? 20)) * 1000,
  keepAliveMs: Math.max(1, Number(process.env.KEEPALIVE_MINUTES ?? 4)) * 60 * 1000,
  browserChannel: process.env.BROWSER_CHANNEL?.trim() || 'chrome',
  profileDir: process.env.PROFILE_DIR?.trim() || './perfil-navegador',
  /** Clone do effectus-backend para a atualização automática ("desligado" desliga). */
  updateRepo: process.env.ROBO_ATUALIZAR_REPO,
  updateCheckMs: Math.max(2, Number(process.env.ROBO_ATUALIZAR_MINUTOS ?? 10)) * 60 * 1000,
};
