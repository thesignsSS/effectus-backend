import { describe, expect, it } from 'vitest';
import {
  MarketingProperty,
  MarketingPropertyData,
  MarketingPropertyStore,
  PropertyPhoto,
} from '../../src/app/domain/interfaces/marketing-property-store.interface.js';
import {
  MarketingPropertyService,
  parseMoney,
  sanitizePropertyInput,
} from '../../src/app/services/marketing-property.service.js';

class MemoryStore implements MarketingPropertyStore {
  items: MarketingProperty[] = [];
  async create(data: MarketingPropertyData, author: { id: string; name: string }) {
    const now = new Date().toISOString();
    const item: MarketingProperty = {
      ...data,
      id: `imv-${this.items.length + 1}`,
      photos: [],
      createdBy: author.id,
      createdByName: author.name,
      createdAt: now,
      updatedAt: now,
    };
    this.items.push(item);
    return item;
  }
  async getById(id: string) {
    return this.items.find((item) => item.id === id) ?? null;
  }
  async list() {
    return this.items;
  }
  async update(id: string, patch: Partial<MarketingPropertyData> & { photos?: PropertyPhoto[] }) {
    const item = this.items.find((entry) => entry.id === id)!;
    Object.assign(item, patch);
    return item;
  }
  async delete(id: string) {
    this.items = this.items.filter((item) => item.id !== id);
  }
}

function setup() {
  const store = new MemoryStore();
  const storage = { upload: async (_file: Buffer, name: string) => `s/${name}`, download: async () => Buffer.from('img') };
  return { store, service: new MarketingPropertyService(store, storage) };
}

const BASE = { title: 'Casa 3 quartos no Eusébio', propertyType: 'Casa', price: 'R$ 350.000,00' };

describe('Marketing: imóveis', () => {
  it('valor em reais em vários formatos', () => {
    expect(parseMoney('R$ 350.000,00')).toBe(350000);
    expect(parseMoney('350.000')).toBe(350000);
    expect(parseMoney('1250,5')).toBe(1250.5);
    expect(parseMoney(420)).toBe(420);
    expect(parseMoney('')).toBeNull();
    expect(() => parseMoney('abc')).toThrow('Valor inválido');
  });

  it('cadastro exige título e tipo válido; normaliza CEP, UF e características', () => {
    expect(() => sanitizePropertyInput({ propertyType: 'Casa' }, false)).toThrow('Título obrigatório');
    expect(() => sanitizePropertyInput({ title: 'x', propertyType: 'Castelo' }, false)).toThrow('Tipo de imóvel inválido');

    const data = sanitizePropertyInput(
      { ...BASE, cep: '61.760-000', uf: 'ce', bedrooms: '3', features: ['Piscina', 'piscina', ' Varanda '] },
      false,
    );
    expect(data).toMatchObject({
      purpose: 'venda',
      status: 'rascunho',
      price: 350000,
      cep: '61760000',
      uf: 'CE',
      bedrooms: 3,
      features: ['Piscina', 'Varanda'],
    });
    expect(() => sanitizePropertyInput({ ...BASE, uf: 'XX' }, false)).toThrow('UF inválida');
  });

  it('edição só mexe no que veio', async () => {
    const { service } = setup();
    const created = await service.create({ ...BASE, bedrooms: 3 }, { id: 'u1', name: 'Admin' });
    const updated = await service.update(created.id, { status: 'ativo' });

    expect(updated.status).toBe('ativo');
    expect(updated.bedrooms).toBe(3);
    expect(updated.title).toBe(BASE.title);
  });

  it('fotos: só imagens, a escolhida vira capa e pode ser tirada', async () => {
    const { service } = setup();
    const created = await service.create(BASE, { id: 'u1', name: 'Admin' });
    const file = Buffer.from('img');

    await expect(service.addPhoto(created.id, { filename: 'a.pdf', contentType: 'application/pdf', file })).rejects.toThrow(
      'Foto inválida',
    );
    await service.addPhoto(created.id, { filename: 'sala.jpg', contentType: 'image/jpeg', file });
    const withTwo = await service.addPhoto(created.id, { filename: 'fachada.png', contentType: 'image/png', file });
    const cover = await service.setCover(created.id, withTwo.photos[1].id);

    expect(cover.photos.map((photo) => photo.filename)).toEqual(['fachada.png', 'sala.jpg']);

    const removed = await service.removePhoto(created.id, cover.photos[1].id);
    expect(removed.photos.map((photo) => photo.filename)).toEqual(['fachada.png']);
  });
});
