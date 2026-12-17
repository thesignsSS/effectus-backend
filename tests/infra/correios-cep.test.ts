import { describe, expect, it } from 'vitest';
import { findConsistencyIssues } from '../../src/app/domain/constants/caixa-consistency.js';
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

  it('troca segura (único CEP da rua no bairro) não trava o robô; em outro bairro, trava (PROP-599)', async () => {
    const rua = [{ cep: '60351-840', logradouro: 'Rua Fulana de Tal', complemento: '', bairro: 'Bairro Novo', localidade: 'Fortaleza', uf: 'CE' }];
    const endereco = { cep: '60351040', street: 'FULANA DE TAL', number: '3836', district: 'BAIRRO NOVO', city: 'FORTALEZA', uf: 'CE' };
    const fetcher = async (url: string) => (/\/60351040\//.test(url) ? { erro: 'true' } : /FULANA/.test(url) ? rua : []);
    const segura = await checkRegistrationCep(endereco, fetcher);
    expect(segura.cep).toBe('60351840');
    expect(segura.alert).toContain('não trava o robô');
    expect(findConsistencyIssues({ 'Alertas do Cadastro': segura.alert })).toEqual([]);

    const outroBairro = await checkRegistrationCep({ ...endereco, district: 'OUTRO LUGAR' }, fetcher);
    expect(outroBairro.cep).toBe('60351840');
    expect(outroBairro.alert).toContain('Confira e apague este alerta');
    expect(findConsistencyIssues({ 'Alertas do Cadastro': `${segura.alert}; ${outroBairro.alert}` })).toEqual([`Conferir: ${outroBairro.alert}`]);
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
