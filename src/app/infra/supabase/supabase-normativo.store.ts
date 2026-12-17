import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type {
  NormativoResumo,
  NormativoStore,
  TrechoEncontrado,
} from '../../services/normativo-knowledge.service.js';

const INSERT_BATCH = 50;

export class SupabaseNormativoStore implements NormativoStore {
  private readonly client: SupabaseClient;

  constructor(config: { url?: string; serviceRoleKey?: string }) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for normativos');
    }

    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async save(input: Parameters<NormativoStore['save']>[0]): Promise<NormativoResumo> {
    const { data: row, error } = await this.client
      .from('normativos')
      .insert({
        nome: input.nome,
        arquivo: input.arquivo,
        ativo: false,
        trechos: input.trechos.length,
        enviado_por: input.autor.id,
        enviado_por_nome: input.autor.name,
      })
      .select('*')
      .single();

    if (error || !row) {
      throw new Error(`Supabase normativo insert failed: ${error?.message ?? 'sem retorno'}`);
    }

    try {
      for (let start = 0; start < input.trechos.length; start += INSERT_BATCH) {
        const { error: trechoError } = await this.client.from('normativo_trechos').insert(
          input.trechos.slice(start, start + INSERT_BATCH).map((trecho, index) => ({
            normativo_id: row.id,
            ordem: start + index,
            item: trecho.item,
            titulo: trecho.titulo,
            texto: trecho.texto,
            embedding: JSON.stringify(trecho.embedding),
          })),
        );

        if (trechoError) {
          throw new Error(`Supabase normativo trechos insert failed: ${trechoError.message}`);
        }
      }

      // Só ativa a versão nova depois de tudo gravado; a anterior de mesmo nome sai.
      const { error: oldError } = await this.client
        .from('normativos')
        .update({ ativo: false })
        .eq('nome', input.nome)
        .neq('id', row.id);
      if (oldError) throw new Error(`Supabase normativo update failed: ${oldError.message}`);

      const { error: activeError } = await this.client.from('normativos').update({ ativo: true }).eq('id', row.id);
      if (activeError) throw new Error(`Supabase normativo update failed: ${activeError.message}`);
    } catch (saveError) {
      await this.client.from('normativos').delete().eq('id', row.id);
      throw saveError;
    }

    return toResumo({ ...row, ativo: true });
  }

  async list(): Promise<NormativoResumo[]> {
    const { data, error } = await this.client
      .from('normativos')
      .select('*')
      .order('ativo', { ascending: false })
      .order('created_at', { ascending: false });

    if (error) {
      throw new Error(`Supabase normativos list failed: ${error.message}`);
    }

    return (data ?? []).map(toResumo);
  }

  async remove(id: string): Promise<void> {
    const { error } = await this.client.from('normativos').delete().eq('id', id);

    if (error) {
      throw new Error(`Supabase normativo delete failed: ${error.message}`);
    }
  }

  async search(input: { embedding: number[]; texto: string; limite: number }): Promise<TrechoEncontrado[]> {
    const { data, error } = await this.client.rpc('buscar_normativo', {
      consulta_embedding: JSON.stringify(input.embedding),
      consulta_texto: input.texto,
      limite: input.limite,
    });

    if (error) {
      throw new Error(`Supabase normativo search failed: ${error.message}`);
    }

    return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.id),
      documento: String(row.documento ?? ''),
      item: String(row.item ?? ''),
      titulo: String(row.titulo ?? ''),
      texto: String(row.texto ?? ''),
      similaridade: Number(row.similaridade ?? 0),
      exato: row.exato === true,
    }));
  }
}

function toResumo(row: Record<string, unknown>): NormativoResumo {
  return {
    id: String(row.id),
    nome: String(row.nome ?? ''),
    arquivo: String(row.arquivo ?? ''),
    ativo: row.ativo === true,
    trechos: Number(row.trechos ?? 0),
    enviadoPorNome: String(row.enviado_por_nome ?? ''),
    criadoEm: String(row.created_at ?? ''),
  };
}
