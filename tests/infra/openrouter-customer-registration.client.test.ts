import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OpenRouterCustomerRegistrationClient,
  selectImages,
} from '../../src/app/infra/llm/openrouter-customer-registration.client.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const config = { apiKey: 'k', model: 'm', baseUrl: 'https://ia.test' };
const LONG_TEXT = 'texto selecionavel do documento '.repeat(20);

function image(name: string, size = 10) {
  return { filename: name, mimeType: 'image/png', dataUrl: `data:image/png;base64,${'A'.repeat(size)}` };
}

function document(filename: string, pages: number, text = '', size = 10) {
  return {
    filename,
    originalName: filename,
    text,
    visionInputs: Array.from({ length: pages }, (_, page) => image(`${filename}_pagina_${page + 1}`, size)),
  };
}

function input(documents: ReturnType<typeof document>[]) {
  return { clientName: 'Cliente', brokerName: 'Corretor', additionalMessages: [], documentTexts: documents };
}

function sentImages(call: unknown): string[] {
  const body = JSON.parse((call as [string, { body: string }])[1].body);
  return (body.messages[1].content as Array<{ type: string; image_url?: { url: string } }>)
    .filter((part) => part.type === 'image_url')
    .map((part) => part.image_url!.url);
}

describe('selectImages', () => {
  it('escaneados primeiro e a 1ª página de cada documento antes das seguintes', () => {
    const docs = [
      document('contracheque.pdf', 3, LONG_TEXT),
      document('rg-escaneado.pdf', 5),
      document('enel.pdf', 3, LONG_TEXT),
    ];

    const picked = selectImages(docs, { images: 4, bytes: 1_000_000 }).map(({ image }) => image.filename);

    expect(picked).toEqual([
      'rg-escaneado.pdf_pagina_1',
      'contracheque.pdf_pagina_1',
      'enel.pdf_pagina_1',
      'rg-escaneado.pdf_pagina_2',
    ]);
  });

  it('CNH e fotos entram antes dos PDFs escaneados (PROP-594)', () => {
    const docs = [
      ...Array.from({ length: 6 }, (_, index) => document(`comprovante${index}.pdf`, 2)),
      document('PHOTO-2026-12-12-17-21-18.jpg.jpeg', 1, 'REPUBLICA FEDERATIVA DO BRASIL CARTEIRA NACIONAL DE HABILITAÇÃO'),
      document('PHOTO-2026-12-12-18-19-21.jpg.jpeg', 1),
    ];

    const picked = selectImages(docs, { images: 3, bytes: 1_000_000 }).map(({ image }) => image.filename);

    expect(picked).toEqual([
      'PHOTO-2026-12-12-17-21-18.jpg.jpeg_pagina_1',
      'PHOTO-2026-12-12-18-19-21.jpg.jpeg_pagina_1',
      'comprovante0.pdf_pagina_1',
    ]);
  });

  it('respeita o limite de bytes e pula a imagem que não cabe', () => {
    const docs = [document('grande.pdf', 1, '', 500), document('pequeno.pdf', 2, '', 10)];

    const picked = selectImages(docs, { images: 10, bytes: 200 }).map(({ image }) => image.filename);

    expect(picked).toEqual(['pequeno.pdf_pagina_1', 'pequeno.pdf_pagina_2']);
  });

  it('limite zero: nenhuma imagem', () => {
    expect(selectImages([document('a.pdf', 3)], { images: 0, bytes: 0 })).toEqual([]);
  });
});

describe('Leitura do cadastro pela IA', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('11 PDFs escaneados: manda no máximo 10 imagens', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '{"CPF do Cliente": "61910533394"}' } }] }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const docs = Array.from({ length: 11 }, (_, index) => document(`doc${index}.pdf`, 6));

    const data = await new OpenRouterCustomerRegistrationClient(config, logger).extract(input(docs));

    expect(data?.['CPF do Cliente']).toBe('61910533394');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentImages(fetchMock.mock.calls[0])).toHaveLength(10);
  });

  it('se a IA recusar, tenta de novo com menos imagens e depois só com o texto', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 413, text: async () => 'payload too large' })
      .mockResolvedValueOnce({ ok: false, status: 400, text: async () => 'too many images' })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: '{"Sexo": "FEMININO"}' } }] }),
      });
    vi.stubGlobal('fetch', fetchMock);
    const docs = Array.from({ length: 4 }, (_, index) => document(`doc${index}.pdf`, 5));

    const data = await new OpenRouterCustomerRegistrationClient(config, logger).extract(input(docs));

    expect(data?.Sexo).toBe('FEMININO');
    expect(fetchMock.mock.calls.map((call) => sentImages(call).length)).toEqual([10, 6, 0]);
  });

  it('se todas as tentativas falharem, o erro diz o motivo de cada uma', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 413, text: async () => 'payload too large' })),
    );

    await expect(
      new OpenRouterCustomerRegistrationClient(config, logger).extract(input([document('a.pdf', 2)])),
    ).rejects.toThrow(/10 imagens: IA recusou \(413: payload too large\).*0 imagens/);
  });

  it('texto muito longo de um documento é cortado', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '{}' } }] }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    await new OpenRouterCustomerRegistrationClient(config, logger).extract(
      input([document('extrato.pdf', 0, 'x'.repeat(40_000))]),
    );

    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    const prompt = body.messages[1].content[0].text as string;
    expect(prompt).toContain('(texto cortado: documento longo)');
    expect(prompt.length).toBeLessThan(25_000);
  });
});
