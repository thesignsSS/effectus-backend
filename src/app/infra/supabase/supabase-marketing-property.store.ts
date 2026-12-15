import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  MarketingProperty,
  MarketingPropertyData,
  MarketingPropertyStore,
  PropertyPhoto,
} from '../../domain/interfaces/marketing-property-store.interface.js';

const TABLE = 'marketing_properties';

/** Campo do domínio → coluna da tabela. */
const COLUMNS: Record<keyof MarketingPropertyData | 'photos', string> = {
  title: 'title',
  purpose: 'purpose',
  propertyType: 'property_type',
  status: 'status',
  price: 'price',
  condoFee: 'condo_fee',
  iptu: 'iptu',
  cep: 'cep',
  address: 'address',
  addressNumber: 'address_number',
  complement: 'complement',
  neighborhood: 'neighborhood',
  city: 'city',
  uf: 'uf',
  bedrooms: 'bedrooms',
  suites: 'suites',
  bathrooms: 'bathrooms',
  parkingSpaces: 'parking_spaces',
  areaM2: 'area_m2',
  description: 'description',
  features: 'features',
  creci: 'creci',
  photos: 'photos',
};

type Row = Record<string, unknown>;

export class SupabaseMarketingPropertyStore implements MarketingPropertyStore {
  private readonly client: SupabaseClient;

  constructor(config: { url?: string; serviceRoleKey?: string }) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for marketing properties');
    }

    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async create(data: MarketingPropertyData, author: { id: string; name: string }): Promise<MarketingProperty> {
    const { data: row, error } = await this.client
      .from(TABLE)
      .insert({ ...toRow(data), created_by: author.id, created_by_name: author.name })
      .select('*')
      .single();

    if (error) {
      throw new Error(`Supabase marketing_properties insert failed: ${error.message}`);
    }

    return mapRow(row as Row);
  }

  async getById(id: string): Promise<MarketingProperty | null> {
    const { data, error } = await this.client.from(TABLE).select('*').eq('id', id).maybeSingle();

    if (error) {
      throw new Error(`Supabase marketing_properties select failed: ${error.message}`);
    }

    return data ? mapRow(data as Row) : null;
  }

  async list(limit: number): Promise<MarketingProperty[]> {
    const { data, error } = await this.client
      .from(TABLE)
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      throw new Error(`Supabase marketing_properties list failed: ${error.message}`);
    }

    return (data as Row[]).map(mapRow);
  }

  async update(
    id: string,
    patch: Partial<MarketingPropertyData> & { photos?: PropertyPhoto[] },
  ): Promise<MarketingProperty> {
    const { data, error } = await this.client
      .from(TABLE)
      .update({ ...toRow(patch), updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();

    if (error) {
      throw new Error(`Supabase marketing_properties update failed: ${error.message}`);
    }

    return mapRow(data as Row);
  }

  async delete(id: string): Promise<void> {
    const { error } = await this.client.from(TABLE).delete().eq('id', id);

    if (error) {
      throw new Error(`Supabase marketing_properties delete failed: ${error.message}`);
    }
  }
}

function toRow(data: Partial<MarketingPropertyData> & { photos?: PropertyPhoto[] }): Row {
  const row: Row = {};

  for (const [key, column] of Object.entries(COLUMNS)) {
    const value = (data as Record<string, unknown>)[key];

    if (value !== undefined) {
      row[column] = value;
    }
  }

  return row;
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function mapRow(row: Row): MarketingProperty {
  const text = (column: string) => (typeof row[column] === 'string' ? (row[column] as string) : null);

  return {
    id: row.id as string,
    title: (row.title as string) ?? '',
    purpose: row.purpose === 'aluguel' ? 'aluguel' : 'venda',
    propertyType: (row.property_type as string) ?? '',
    status: (row.status as MarketingProperty['status']) ?? 'rascunho',
    price: numberOrNull(row.price),
    condoFee: numberOrNull(row.condo_fee),
    iptu: numberOrNull(row.iptu),
    cep: text('cep'),
    address: text('address'),
    addressNumber: text('address_number'),
    complement: text('complement'),
    neighborhood: text('neighborhood'),
    city: text('city'),
    uf: text('uf'),
    bedrooms: numberOrNull(row.bedrooms),
    suites: numberOrNull(row.suites),
    bathrooms: numberOrNull(row.bathrooms),
    parkingSpaces: numberOrNull(row.parking_spaces),
    areaM2: numberOrNull(row.area_m2),
    description: text('description'),
    features: Array.isArray(row.features) ? (row.features as string[]) : [],
    creci: text('creci'),
    photos: Array.isArray(row.photos) ? (row.photos as PropertyPhoto[]) : [],
    createdBy: text('created_by'),
    createdByName: text('created_by_name'),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}
