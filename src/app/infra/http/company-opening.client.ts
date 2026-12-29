/**
 * Data de abertura da empresa pelo CNPJ (BrasilAPI, serviço público e gratuito com os
 * dados abertos da Receita). Só o CNPJ sai daqui. Sem resposta: undefined.
 */
export async function findCompanyOpening(
  cnpj: string,
  fetcher: (url: string) => Promise<unknown> = getJson,
): Promise<string | undefined> {
  const digits = cnpj.replace(/\D/g, '');
  if (digits.length !== 14) return undefined;

  const found = (await fetcher(`https://brasilapi.com.br/api/cnpj/v1/${digits}`).catch(() => undefined)) as
    | { data_inicio_atividade?: unknown }
    | undefined;
  const match = String(found?.data_inicio_atividade ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : undefined;
}

async function getJson(url: string): Promise<unknown> {
  // A BrasilAPI recusa (403) quem não se identifica, como o fetch do Node sem User-Agent próprio (PROP-621).
  const response = await fetch(url, {
    headers: { 'User-Agent': 'consulta-cnpj/1.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  return response.ok ? response.json() : undefined;
}
