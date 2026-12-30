import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

/**
 * Em que computador este robô está e se é ele que o admin escolheu no site.
 *
 * O código sai do nome do Windows e da pasta do robô: não muda quando o robô se
 * atualiza e é diferente em cada computador. O nome que aparece no site começa
 * com o do Windows e pode ser trocado lá.
 */
const machineId = createHash('sha256')
  .update(`${os.hostname()}|${path.resolve(process.cwd())}`.toLowerCase())
  .digest('hex')
  .slice(0, 24);

export const machineHeaders = {
  'x-robot-machine': machineId,
  'x-robot-name': encodeURIComponent(os.hostname()),
};

// Até o servidor responder vale "em uso": quem decide se há trabalho é ele.
let active = true;
let released = false;

/** Este é o computador escolhido no site? */
export function isActiveMachine(): boolean {
  return active;
}

/** Resposta do servidor. Servidor antigo não manda nada: continua em uso. */
export function setActiveMachine(value: boolean | undefined): void {
  active = value !== false;

  if (active) {
    released = false;
  }
}

/** Já fechou as sessões da Caixa depois de deixar de ser o escolhido? */
export function isReleased(): boolean {
  return !active && released;
}

export function markReleased(): void {
  // Escolhido de novo enquanto fechava: não vale.
  released = !active;
}

/** Espera a próxima volta, mas acorda na hora se o computador for trocado no site. */
export async function waitForTurn(ms: number): Promise<void> {
  const before = active;
  const end = Date.now() + ms;

  while (Date.now() < end && active === before) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(500, Math.max(1, end - Date.now()))));
  }
}
