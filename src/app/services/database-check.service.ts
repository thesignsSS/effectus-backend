import { findMissingSqls } from '../domain/constants/database-expectations.js';
import type { IncidentOccurrence } from '../domain/interfaces/incident-store.interface.js';
import type { Logger } from '../domain/interfaces/logger.interface.js';

const CHECK_EVERY_MS = 60 * 60_000;

/**
 * Confere de hora em hora (e logo depois de cada deploy) se todos os SQLs foram
 * rodados no banco. Só lê e avisa: nunca muda o banco.
 */
export class DatabaseCheckService {
  private lastCheckAt = 0;
  private last?: IncidentOccurrence;

  constructor(
    private readonly reader: { read(): Promise<string[]> },
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Falha para registrar, ou undefined quando está tudo no lugar (ou não deu para conferir). */
  async check(): Promise<IncidentOccurrence | undefined> {
    const now = this.now();
    if (now.getTime() - this.lastCheckAt < CHECK_EVERY_MS) return this.last;
    this.lastCheckAt = now.getTime();

    try {
      const missing = findMissingSqls(await this.reader.read());
      this.last = undefined;

      if (missing.length > 0) {
        const sqls = missing.map(({ sql }) => sql);
        this.last = {
          fingerprint: 'banco:sqls',
          // Um registro por dia enquanto faltar: marcar como resolvida sem rodar o SQL reabre no dia seguinte.
          eventKey: `${now.toISOString().slice(0, 10)}:${sqls.join(',')}`,
          kind: 'banco',
          proposalId: null,
          title: sqls.length === 1 ? 'Falta rodar 1 SQL no Supabase' : `Falta rodar ${sqls.length} SQLs no Supabase`,
          message: `Rode no SQL Editor do Supabase, nesta ordem: ${missing.map(({ sql, problems }) => `${sql} (${problems.join('; ')})`).join(' | ')}`,
          evidence: { sqls },
        };
      } else {
        this.logger.info('Banco: todos os SQLs foram rodados');
      }
    } catch (error) {
      // Sem a própria função de conferência não há o que comparar; não atrapalha as outras falhas.
      this.last = undefined;
      this.logger.warn('Banco: não consegui conferir os SQLs (o 20261229_conferencia_do_banco.sql foi rodado?)', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return this.last;
  }
}
