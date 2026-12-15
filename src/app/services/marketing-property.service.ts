import { randomUUID } from 'node:crypto';
import {
  MarketingProperty,
  MarketingPropertyData,
  MarketingPropertyStore,
  PROPERTY_PURPOSES,
  PROPERTY_STATUSES,
  PROPERTY_TYPES,
  PropertyPhoto,
} from '../domain/interfaces/marketing-property-store.interface.js';

export interface MarketingStorage {
  upload(file: Buffer, filename: string, options?: { clientName?: string; brokerName?: string }): Promise<string>;
  download(location: string): Promise<Buffer>;
}

const UFS = new Set([
  'AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA',
  'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO',
]);
const MAX_PHOTOS = 30;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_FEATURES = 40;

type Input = Record<string, unknown>;

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

/** Valor em reais: aceita número ou texto "R$ 250.000,00". */
export function parseMoney(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) throw new Error('Valor inválido');
    return Math.round(value * 100) / 100;
  }

  if (typeof value !== 'string') {
    throw new Error('Valor inválido');
  }

  let cleaned = value.replace(/[R$\s]/g, '');

  if (cleaned.includes(',')) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    cleaned = cleaned.replace(/\./g, '');
  }

  const parsed = Number(cleaned);

  if (!cleaned || !Number.isFinite(parsed) || parsed < 0 || parsed > 1e11) {
    throw new Error('Valor inválido');
  }

  return Math.round(parsed * 100) / 100;
}

function count(value: unknown, label: string): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 999) {
    throw new Error(`${label} inválido`);
  }

  return parsed;
}

function area(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const parsed = Number(String(value).replace(',', '.'));

  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 10_000_000) {
    throw new Error('Área inválida');
  }

  return Math.round(parsed * 100) / 100;
}

/**
 * Normaliza o que veio do site. `partial` = edição: só o que veio é mexido.
 * No cadastro, título e tipo são obrigatórios.
 */
export function sanitizePropertyInput(input: Input, partial: boolean): Partial<MarketingPropertyData> {
  const data: Partial<MarketingPropertyData> = {};
  const has = (key: string) => Object.prototype.hasOwnProperty.call(input, key);

  if (!partial || has('title')) {
    const title = text(input.title, 120);
    if (!title) throw new Error('Título obrigatório');
    data.title = title;
  }

  if (!partial || has('propertyType')) {
    const type = text(input.propertyType, 60);
    if (!type || !(PROPERTY_TYPES as readonly string[]).includes(type)) throw new Error('Tipo de imóvel inválido');
    data.propertyType = type;
  }

  if (!partial || has('purpose')) {
    const purpose = input.purpose ?? 'venda';
    if (!(PROPERTY_PURPOSES as readonly unknown[]).includes(purpose)) throw new Error('Finalidade inválida');
    data.purpose = purpose as MarketingPropertyData['purpose'];
  }

  if (!partial || has('status')) {
    const status = input.status ?? 'rascunho';
    if (!(PROPERTY_STATUSES as readonly unknown[]).includes(status)) throw new Error('Situação inválida');
    data.status = status as MarketingPropertyData['status'];
  }

  if (!partial || has('price')) data.price = parseMoney(input.price);
  if (!partial || has('condoFee')) data.condoFee = parseMoney(input.condoFee);
  if (!partial || has('iptu')) data.iptu = parseMoney(input.iptu);

  if (!partial || has('cep')) {
    const cep = typeof input.cep === 'string' ? input.cep.replace(/\D/g, '') : '';
    if (cep && cep.length !== 8) throw new Error('CEP inválido');
    data.cep = cep || null;
  }

  if (!partial || has('uf')) {
    const uf = text(input.uf, 2)?.toUpperCase() ?? null;
    if (uf && !UFS.has(uf)) throw new Error('UF inválida');
    data.uf = uf;
  }

  const texts: Array<[keyof MarketingPropertyData, number]> = [
    ['address', 160],
    ['addressNumber', 20],
    ['complement', 80],
    ['neighborhood', 80],
    ['city', 80],
    ['creci', 30],
  ];

  for (const [key, max] of texts) {
    if (!partial || has(key)) (data as Record<string, unknown>)[key] = text(input[key], max);
  }

  if (!partial || has('description')) {
    const description = typeof input.description === 'string' ? input.description.trim().slice(0, 5000) : '';
    data.description = description || null;
  }

  if (!partial || has('bedrooms')) data.bedrooms = count(input.bedrooms, 'Quartos');
  if (!partial || has('suites')) data.suites = count(input.suites, 'Suítes');
  if (!partial || has('bathrooms')) data.bathrooms = count(input.bathrooms, 'Banheiros');
  if (!partial || has('parkingSpaces')) data.parkingSpaces = count(input.parkingSpaces, 'Vagas');
  if (!partial || has('areaM2')) data.areaM2 = area(input.areaM2);

  if (!partial || has('features')) {
    const list = Array.isArray(input.features) ? input.features : [];
    const seen = new Set<string>();
    data.features = list
      .map((item) => text(item, 60))
      .filter((item): item is string => Boolean(item && !seen.has(item.toLowerCase()) && seen.add(item.toLowerCase())))
      .slice(0, MAX_FEATURES);
  }

  return data;
}

function safeFilename(value: string): string {
  const cleaned = value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\w.\- ]+/g, '_')
    .trim()
    .slice(-120);

  return cleaned || 'foto';
}

/** Marketing → Imóveis: cadastro que alimenta anúncios e portais. */
export class MarketingPropertyService {
  constructor(
    private readonly store: MarketingPropertyStore,
    private readonly storage: MarketingStorage,
    private readonly now: () => Date = () => new Date(),
  ) {}

  list(): Promise<MarketingProperty[]> {
    return this.store.list(500);
  }

  async get(id: string): Promise<MarketingProperty> {
    const property = await this.store.getById(id);

    if (!property) {
      throw new Error('Imóvel não encontrado');
    }

    return property;
  }

  create(input: Input, author: { id: string; name: string }): Promise<MarketingProperty> {
    return this.store.create(sanitizePropertyInput(input, false) as MarketingPropertyData, author);
  }

  async update(id: string, input: Input): Promise<MarketingProperty> {
    await this.get(id);
    return this.store.update(id, sanitizePropertyInput(input, true));
  }

  async remove(id: string): Promise<void> {
    await this.get(id);
    await this.store.delete(id);
  }

  async addPhoto(id: string, input: { filename: string; contentType: string; file: Buffer }): Promise<MarketingProperty> {
    const property = await this.get(id);

    if (!PHOTO_TYPES.has(input.contentType)) {
      throw new Error('Foto inválida: use JPG, PNG ou WEBP');
    }

    if (input.file.length === 0 || input.file.length > MAX_PHOTO_BYTES) {
      throw new Error('Foto inválida: até 10 MB');
    }

    if (property.photos.length >= MAX_PHOTOS) {
      throw new Error(`Foto inválida: no máximo ${MAX_PHOTOS} fotos por imóvel`);
    }

    const filename = safeFilename(input.filename);
    const storageLocation = await this.storage.upload(input.file, `imovel_${id}_${Date.now()}_${filename}`, {
      clientName: `imovel ${property.title}`,
      brokerName: 'marketing',
    });
    const photo: PropertyPhoto = {
      id: randomUUID(),
      filename,
      contentType: input.contentType,
      sizeBytes: input.file.length,
      storageLocation,
      uploadedAt: this.now().toISOString(),
    };

    return this.store.update(id, { photos: [...property.photos, photo] });
  }

  async removePhoto(id: string, photoId: string): Promise<MarketingProperty> {
    const property = await this.get(id);

    if (!property.photos.some((photo) => photo.id === photoId)) {
      throw new Error('Foto não encontrada');
    }

    return this.store.update(id, { photos: property.photos.filter((photo) => photo.id !== photoId) });
  }

  /** A primeira foto é a capa do anúncio. */
  async setCover(id: string, photoId: string): Promise<MarketingProperty> {
    const property = await this.get(id);
    const cover = property.photos.find((photo) => photo.id === photoId);

    if (!cover) {
      throw new Error('Foto não encontrada');
    }

    return this.store.update(id, { photos: [cover, ...property.photos.filter((photo) => photo.id !== photoId)] });
  }

  async downloadPhoto(id: string, photoId: string): Promise<{ file: Buffer; photo: PropertyPhoto }> {
    const property = await this.get(id);
    const photo = property.photos.find((item) => item.id === photoId);

    if (!photo) {
      throw new Error('Foto não encontrada');
    }

    return { file: await this.storage.download(photo.storageLocation), photo };
  }
}
