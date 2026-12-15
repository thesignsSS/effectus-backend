export const PROPERTY_PURPOSES = ['venda', 'aluguel'] as const;
export type PropertyPurpose = (typeof PROPERTY_PURPOSES)[number];

export const PROPERTY_STATUSES = ['rascunho', 'ativo', 'pausado', 'vendido', 'alugado'] as const;
export type PropertyStatus = (typeof PROPERTY_STATUSES)[number];

export const PROPERTY_TYPES = [
  'Apartamento',
  'Casa',
  'Casa de condomínio',
  'Cobertura',
  'Kitnet/Studio',
  'Terreno/Lote',
  'Sala comercial',
  'Loja',
  'Galpão',
  'Chácara/Sítio',
] as const;

export interface PropertyPhoto {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  storageLocation: string;
  uploadedAt: string;
}

/** Campos que o admin preenche no cadastro do imóvel. */
export interface MarketingPropertyData {
  title: string;
  purpose: PropertyPurpose;
  propertyType: string;
  status: PropertyStatus;
  price: number | null;
  condoFee: number | null;
  iptu: number | null;
  cep: string | null;
  address: string | null;
  addressNumber: string | null;
  complement: string | null;
  neighborhood: string | null;
  city: string | null;
  uf: string | null;
  bedrooms: number | null;
  suites: number | null;
  bathrooms: number | null;
  parkingSpaces: number | null;
  areaM2: number | null;
  description: string | null;
  features: string[];
  creci: string | null;
}

export interface MarketingProperty extends MarketingPropertyData {
  id: string;
  photos: PropertyPhoto[];
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MarketingPropertyStore {
  create(data: MarketingPropertyData, author: { id: string; name: string }): Promise<MarketingProperty>;
  getById(id: string): Promise<MarketingProperty | null>;
  list(limit: number): Promise<MarketingProperty[]>;
  update(id: string, patch: Partial<MarketingPropertyData> & { photos?: PropertyPhoto[] }): Promise<MarketingProperty>;
  delete(id: string): Promise<void>;
}
