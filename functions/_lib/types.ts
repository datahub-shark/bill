export interface Env {
  DB: D1Database;
  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
}

export interface InvoiceRow {
  id: string;
  token: string;
  code: string;
  customer_label: string;
  currency: string;
  exchange_rate: number;
  note: string;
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
  kind: 'bill' | 'product';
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
}

export interface InvoiceDetail extends InvoiceRow {
  items: InvoiceItemRow[];
  attachments: AttachmentMetaRow[];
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
  is_active?: boolean;
  items: InvoiceItemInput[];
}

export interface AttachmentInput {
  kind: 'bill' | 'product';
  caption?: string;
  mime_type: string;
  data_base64: string;
}
