import { describe, expect, it, vi } from 'vitest';
import { emptyCustomerRegistrationData } from '../../src/app/domain/constants/customer-registration-fields.constants.js';
import { GenerateCustomerRegistrationReportUseCase } from '../../src/app/use-cases/generate-customer-registration-report.usecase.js';

// PROP-602: RG do Ceará com a filiação sem rótulo; a leitura principal pegou só o pai.
function useCaseWith(extractor: Record<string, unknown>) {
  return new GenerateCustomerRegistrationReportUseCase(
    {} as never,
    {} as never,
    { extract: () => ({}) } as never,
    { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    extractor as never,
  );
}

const image = { mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,AAAA' };
const session = {
  chatId: 'proposal:p1',
  clientName: 'Fulano Teste',
  brokerName: 'CORRETOR',
  additionalMessages: [],
  documentReadings: [
    // Como na PROP-602: PDFs com páginas em imagem e nome com sublinhado vêm antes da foto do RG.
    { filename: 'conta.pdf', originalName: 'Conta_Agua_11-2026.pdf', extension: 'pdf', text: 'CONTA DE AGUA VENCIMENTO 07/12/2026', receivedAt: '', visionInputs: [image] },
    { filename: 'cc1.pdf', originalName: '737_MENSAL_102026.pdf', extension: 'pdf', text: 'DEMONSTRATIVO', receivedAt: '', visionInputs: [image] },
    { filename: 'cc2.pdf', originalName: '737_MENSAL_112026.pdf', extension: 'pdf', text: 'DEMONSTRATIVO', receivedAt: '', visionInputs: [image] },
    { filename: 'form.txt', originalName: 'dados_formulario_fulano.txt', extension: 'txt', text: 'Dados do formulário', receivedAt: '', visionInputs: [] },
    { filename: 'foto1.jpeg', originalName: 'WhatsApp Image 1.jpeg', extension: 'jpeg', text: '', receivedAt: '', visionInputs: [image] },
  ],
};

describe('filiação pela identidade', () => {
  it('Nome da Mãe vazio: lê só a filiação na foto da identidade', async () => {
    const extractor = {
      extract: vi.fn().mockResolvedValue({ ...emptyCustomerRegistrationData(), 'Nome do Cliente Completo': 'FULANO TESTE', 'Nome do Pai': 'PAI EXEMPLO' }),
      extractParents: vi.fn().mockResolvedValue({ 'Nome do Pai': 'PAI EXEMPLO', 'Nome da Mãe': 'MAE EXEMPLO DA SILVA' }),
    };
    const { data, extractionEngine } = await useCaseWith(extractor).extractRegistrationData(session as never);

    expect(extractor.extractParents).toHaveBeenCalledTimes(1);
    expect(extractor.extractParents.mock.calls[0][0].document.originalName).toBe('WhatsApp Image 1.jpeg');
    expect(data['Nome da Mãe'].toUpperCase()).toBe('MAE EXEMPLO DA SILVA');
    expect(data['Nome do Pai'].toUpperCase()).toBe('PAI EXEMPLO');
    expect(extractionEngine).toContain('filiação pela identidade');
  });

  it('não troca a mãe já lida e não aceita o nome do pai como mãe', async () => {
    const comMae = {
      extract: vi.fn().mockResolvedValue({ ...emptyCustomerRegistrationData(), 'Nome da Mãe': 'MAE LIDA' }),
      extractParents: vi.fn(),
    };
    await useCaseWith(comMae).extractRegistrationData(session as never);
    expect(comMae.extractParents).not.toHaveBeenCalled();

    const repetida = {
      extract: vi.fn().mockResolvedValue({ ...emptyCustomerRegistrationData(), 'Nome do Pai': 'PAI EXEMPLO' }),
      extractParents: vi.fn().mockResolvedValue({ 'Nome da Mãe': 'PAI EXEMPLO' }),
    };
    const { data } = await useCaseWith(repetida).extractRegistrationData(session as never);
    expect(data['Nome da Mãe']).toBe('');
  });
});
