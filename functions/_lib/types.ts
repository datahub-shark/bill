export interface Env {
  DB: D1Database;
  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
}

export type AttachmentKind = 'bill' | 'shipping' | 'product';
export type IntlShippingStatus = 'pending' | 'billed' | 'paid';

export interface IntlShipping {
  status: IntlShippingStatus;
  amount: number | null;
  currency: string;
  tracking_code: string;
  weight: string;
  note: string;
}

export interface InvoiceRow {
  id: string;
  token: string;
  code: string;
  customer_label: string;
  currency: string;
  exchange_rate: number;
  note: string;
  intl_shipping_json?: string;
  grand_total_vnd?: number | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface InvoiceItemRow {
  id: string;
  invoice_id: string;
  sort_order: number;
  name: string;
  product_url: string;
  quantity: number;
  unit_price_foreign: number;
  currency: string | null;
  exchange_rate: number | null;
  note: string;
}

export interface AttachmentMetaRow {
  id: string;
  invoice_id: string;
  kind: AttachmentKind;
  caption: string;
  mime_type: string;
  size_bytes: number;
  sort_order: number;
  created_at: string;
}

export interface AttachmentFullRow extends AttachmentMetaRow {
  data_base64: string;
}

export interface InvoiceSummary extends InvoiceRow {
  item_count: number;
  attachment_count: number;
  total_vnd: number;
  total_foreign: number;
  intl_shipping: IntlShipping | null;
}

export interface InvoiceDetail extends InvoiceRow {
  items: InvoiceItemRow[];
  attachments: AttachmentMetaRow[];
  intl_shipping: IntlShipping | null;
}

export interface InvoiceItemInput {
  name: string;
  product_url?: string;
  quantity: number;
  unit_price_foreign: number;
  currency?: string | null;
  exchange_rate?: number | null;
  note?: string;
}

export interface InvoiceInput {
  code?: string;
  customer_label: string;
  currency: string;
  exchange_rate: number;
  note?: string;
  intl_shipping?: Partial<IntlShipping> | null;
  grand_total_vnd?: number | null;
  expected_updated_at?: string;
  is_active?: boolean;
  items: InvoiceItemInput[];
}

export interface AttachmentInput {
  kind: AttachmentKind;
  caption?: string;
  mime_type: string;
  data_base64: string;
}
