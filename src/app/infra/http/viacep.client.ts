/** Endereço pelo CEP no ViaCEP (serviço público; só o CEP é enviado). */
export interface CepAddressLookup {
  (cep: string): Promise<{ logradouro: string; bairro: string; localidade: string; uf: string } | null>;
}

export const lookupViaCep: CepAddressLookup = async (cep) => {
  const digits = cep.replace(/\D/g, '');

  if (digits.length !== 8) {
    return null;
  }

  try {
    const response = await fetch(`https://viacep.com.br/ws/${digits}/json/`, { signal: AbortSignal.timeout(8_000) });
    const data = (await response.json()) as { erro?: boolean | string; logradouro?: string; bairro?: string; localidade?: string; uf?: string };

    return response.ok && !data.erro
      ? { logradouro: data.logradouro ?? '', bairro: data.bairro ?? '', localidade: data.localidade ?? '', uf: data.uf ?? '' }
      : null;
  } catch {
    return null;
  }
};
