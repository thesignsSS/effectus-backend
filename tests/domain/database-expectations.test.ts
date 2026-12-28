import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { DATABASE_EXPECTATIONS, findMissingSqls } from '../../src/app/domain/constants/database-expectations.js';
import { DatabaseCheckService } from '../../src/app/services/database-check.service.js';

const DIR = new URL('../../supabase/migrations/', import.meta.url);
const files = readdirSync(DIR).filter((name) => name.endsWith('.sql'));

/** Banco com tudo que a lista pede. */
const complete = () => {
  const content = new Map<string, string[]>();
  for (const { has = [], contains = {} } of DATABASE_EXPECTATIONS) {
    for (const item of has) content.set(item, content.get(item) ?? []);
    for (const [item, texts] of Object.entries(contains)) {
      content.set(item, [...(content.get(item) ?? []), ...texts.map((text) => (item.startsWith('regra:') ? `'${text}'::text` : text))]);
    }
  }
  return [...content].map(([item, texts]) => (texts.length ? `${item}=${texts.join(', ')}` : item));
};
const without = (start: string) => complete().filter((item) => !item.startsWith(start));

describe('lista do que cada SQL deixa no banco', () => {
  it('todo SQL do repositório está na lista, e a lista não cita SQL que não existe', () => {
    const listed = DATABASE_EXPECTATIONS.map(({ sql }) => sql).filter((sql) => !sql.startsWith('site: '));
    expect([...listed].sort()).toEqual([...files].sort());
  });

  it.each(files)('%s: tabelas, colunas, funções e gatilhos criados são conferidos', (file) => {
    const sql = readFileSync(new URL(file, DIR), 'utf8').replace(/--.*$/gm, '');
    const known = new Set(DATABASE_EXPECTATIONS.flatMap(({ has = [], contains = {} }) => [...has, ...Object.keys(contains)]));
    const created: string[] = [];

    for (const [, table] of sql.matchAll(/create table (?:if not exists )?public\.(\w+)/gi)) created.push(`tabela:${table}`);
    for (const [, name] of sql.matchAll(/create (?:or replace )?function public\.(\w+)/gi)) created.push(`funcao:${name}`);
    for (const [, name, table] of sql.matchAll(/create trigger (\w+)[\s\S]*?\son \w+\.(\w+)/gi)) created.push(`gatilho:${table}.${name}`);
    for (const [, table, body] of sql.matchAll(/alter table public\.(\w+)([^;]*);/gi)) {
      for (const [, column] of body!.matchAll(/add column (?:if not exists )?(\w+)/gi)) created.push(`coluna:${table}.${column}`);
    }

    expect(created.filter((item) => !known.has(item))).toEqual([]);
  });
});

describe('SQL que não foi rodado', () => {
  it('banco completo não tem aviso', () => expect(findMissingSqls(complete())).toEqual([]));

  it('coluna que falta aponta o SQL certo', () => {
    expect(findMissingSqls(without('coluna:notifications.engineering_request_id'))).toEqual([
      { sql: 'site: 20261211160000_engineering_request_notification.sql', problems: ['falta coluna notifications.engineering_request_id'] },
    ]);
  });

  it('regra e função com a versão antiga', () => {
    const old = complete().map((item) =>
      item.startsWith('regra:system_incidents.')
        ? "regra:system_incidents.system_incidents_kind_check=CHECK ((kind = ANY (ARRAY['robo'::text, 'seguranca'::text])))"
        : item.startsWith('funcao:protect_profile_privileges')
          ? 'funcao:protect_profile_privileges=begin return new; end'
          : item,
    );
    expect(findMissingSqls(old).map(({ sql }) => sql)).toEqual([
      '20261223_perfil_protege_consulta_laudo.sql',
      '20261229_conferencia_do_banco.sql',
    ]);
  });

  it('regra de acesso que já devia ter saído; a de leitura fica', () => {
    const items = [...complete(), 'politica:chat_messages.leitura=SELECT'];
    expect(findMissingSqls(items)).toEqual([]);
    expect(findMissingSqls([...items, 'politica:chat_messages.gravar=INSERT']).map(({ sql }) => sql)).toEqual(['20261226_gravacao_so_pelo_servidor.sql']);
  });
});

describe('conferência de hora em hora', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

  it('registra o que falta, não pergunta de novo antes de 1 h e limpa quando o SQL é rodado', async () => {
    let now = new Date('2026-12-29T12:00:00Z');
    const read = vi.fn(async () => without('coluna:profiles.can_consult_laudo'));
    const service = new DatabaseCheckService({ read }, logger as never, () => now);

    const found = await service.check();
    expect(found).toMatchObject({ kind: 'banco', title: 'Falta rodar 1 SQL no Supabase', evidence: { sqls: ['20261216_profile_can_consult_laudo.sql'] } });
    now = new Date('2026-12-29T12:30:00Z');
    expect(await service.check()).toBe(found);
    expect(read).toHaveBeenCalledTimes(1);

    read.mockResolvedValue(complete());
    now = new Date('2026-12-29T13:01:00Z');
    expect(await service.check()).toBeUndefined();
  });

  it('sem conseguir conferir, só escreve no log', async () => {
    const service = new DatabaseCheckService({ read: async () => { throw new Error('function not found'); } }, logger as never);
    expect(await service.check()).toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });
});
