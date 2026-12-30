/** Formatos da API do Mercado Livre usados na sincronização (só os campos lidos). */

export interface MlAttribute {
  id: string;
  name?: string;
  value_name?: string | null;
}

export interface MlVariation {
  id: number;
  price?: number;
  available_quantity: number;
  seller_custom_field?: string | null;
  attributes?: MlAttribute[];
  attribute_combinations?: MlAttribute[];
  picture_ids?: string[];
}

export interface MlPicture {
  id: string;
  url?: string;
  secure_url?: string;
}

export interface MlItem {
  id: string;
  title: string;
  price: number;
  available_quantity: number;
  status: string;
  permalink?: string;
  thumbnail?: string;
  secure_thumbnail?: string;
  pictures?: MlPicture[];
  seller_custom_field?: string | null;
  attributes?: MlAttribute[];
  variations?: MlVariation[];
  listing_type_id?: string;
  shipping?: { logistic_type?: string; mode?: string; tags?: string[] };
}

export interface MlMultigetEntry<T> {
  code: number;
  body: T;
}

export interface MlItemSearch {
  results: string[];
  scroll_id?: string | null;
  paging?: { total: number; offset?: number; limit?: number };
}

export interface MlOrderItem {
  item: {
    id: string;
    title: string;
    seller_sku?: string | null;
    seller_custom_field?: string | null;
    variation_id?: number | null;
    variation_attributes?: { name: string; value_name: string | null }[];
  };
  quantity: number;
  unit_price: number;
  full_unit_price?: number;
  sale_fee?: number | null;
}

export interface MlOrder {
  id: number;
  status: string;
  date_created: string;
  date_closed?: string | null;
  last_updated: string;
  pack_id?: number | null;
  total_amount: number;
  paid_amount?: number;
  buyer: {
    id: number;
    nickname?: string;
    first_name?: string | null;
    last_name?: string | null;
  };
  order_items: MlOrderItem[];
  payments?: {
    id: number;
    status: string;
    date_approved?: string | null;
    payment_type?: string | null;
    shipping_cost?: number | null;
  }[];
  shipping?: { id?: number | null } | null;
  tags?: string[];
}

export interface MlOrderSearch {
  results: MlOrder[];
  paging: { total: number; offset: number; limit: number };
}

export interface MlAddress {
  city?: { name?: string | null } | null;
  state?: { id?: string | null; name?: string | null } | null;
  zip_code?: string | null;
  street_name?: string | null;
  street_number?: string | null;
  comment?: string | null;
  neighborhood?: { name?: string | null } | null;
  receiver_name?: string | null;
}

/** Envio no formato clássico (sem o header x-format-new) */
export interface MlShipment {
  id: number;
  order_id?: number | null;
  status: string;
  substatus?: string | null;
  mode?: string | null;
  logistic_type?: string | null;
  tracking_number?: string | null;
  tracking_method?: string | null;
  last_updated?: string | null;
  receiver_address?: MlAddress | null;
  shipping_option?: {
    name?: string | null;
    estimated_handling_limit?: { date?: string | null } | null;
  } | null;
}

export interface MlBillingInfo {
  billing_info?: {
    doc_type?: string | null;
    doc_number?: string | null;
    additional_info?: { type: string; value: string | null }[];
  };
}
