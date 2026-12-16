import { describe, expect, it } from 'vitest';
import { checkRegistrationCep } from '../../src/app/infra/http/correios-cep.js';

// Respostas reais do ViaCEP (15/12/2026), resumidas.
const ruaB = [
  { cep: '60540-258', logradouro: 'Rua B', complemento: '(Cj Palmares)', bairro: 'Granja Lisboa', localidade: 'Fortaleza', uf: 'CE' },
  { cep: '60874-407', logradouro: 'Rua B', complemento: '', bairro: 'Pedras', localidade: 'Fortaleza', uf: 'CE' },
  { cep: '60873-565', logradouro: 'Rua B', complemento: '(Conjunto Residencial dos Escritores', bairro: 'Paupina', localidade: 'Fortaleza', uf: 'CE' },
];
const endereco598 = { cep: '60873640', street: 'B CONJ RES DOS ESCRITORES', number: '200', district: 'PAUPINA', city: 'FORTALEZA', uf: 'CE' };

describe('conferência do CEP nos Correios', () => {
  it('CEP que não existe: troca pelo da mesma rua no conjunto certo e avisa (PROP-598)', async () => {
    const result = await checkRegistrationCep(endereco598, async (url) =>
      /RUA%20B\//.test(url) ? ruaB : /\/60873640\//.test(url) ? { erro: 'true' } : [],
    );
    expect(result.cep).toBe('60873565');
    expect(result.alert).toMatch(/o CEP 60873-640 do comprovante não existe nos Correios: troquei pelo 60873-565/);
  });

  it('CEP que existe: nada a conferir', async () => {
    const result = await checkRegistrationCep(endereco598, async () => ({ cep: '60873-640', logradouro: 'Rua B', bairro: 'Paupina', localidade: 'Fortaleza', uf: 'CE' }));
    expect(result).toEqual({});
  });

  it('sem internet: não atrapalha', async () => {
    const result = await checkRegistrationCep(endereco598, async () => {
      throw new Error('offline');
    });
    expect(result).toEqual({});
  });

  it('nenhum CEP para a rua: só alerta', async () => {
    const result = await checkRegistrationCep({ ...endereco598, street: 'RUA QUE NAO EXISTE' }, async (url) =>
      /\/60873640\//.test(url) ? { erro: 'true' } : [],
    );
    expect(result.cep).toBeUndefined();
    expect(result.alert).toMatch(/não achei outro para esse endereço/);
  });
});
