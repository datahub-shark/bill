import { generateToken, sanitizeHttpUrl } from './security';
import type {
  AttachmentFullRow,
  AttachmentInput,
  AttachmentKind,
  AttachmentMetaRow,
  IntlShipping,
  IntlShippingStatus,
  InvoiceDetail,
  InvoiceInput,
  InvoiceItemRow,
  InvoiceRow,
  InvoiceSummary,
} from './types';

function nowIso(): string {
  return new Date().toISOString();
}

let hasExtraCols = false;

async function ensureExtraColumns(db: D1Database): Promise<void> {
  if (hasExtraCols) return;
  const info = await db.prepare('PRAGMA table_info(invoices)').all<{ name: string }>();
  const names = new Set((info.results ?? []).map((col) => col.name));
  if (!names.has('intl_shipping_json')) {
    try {
      await db.prepare("ALTER TABLE invoices ADD COLUMN intl_shipping_json TEXT NOT NULL DEFAULT ''").run();
    } catch {
      // Ignore if another concurrent isolate already added it
    }
  }
  if (!names.has('grand_total_vnd')) {
    try {
      await db.prepare('ALTER TABLE invoices ADD COLUMN grand_total_vnd REAL').run();
    } catch {
      // Ignore if another concurrent isolate already added it
    }
  }
  hasExtraCols = true;
}

function parseIntlShipping(raw?: string): IntlShipping | null {
  if (!raw || !raw.trim()) return null;
  try {
    const obj = JSON.parse(raw) as Partial<IntlShipping>;
    const status: IntlShippingStatus =
      obj.status === 'billed' || obj.status === 'paid' ? obj.status : 'pending';
    const rawAmt = obj.amount;
    const amount =
      rawAmt !== null && rawAmt !== undefined && Number.isFinite(Number(rawAmt)) && Number(rawAmt) >= 0
        ? Number(rawAmt)
        : null;
    return {
      status,
      amount,
      currency: String(obj.currency || 'VND').trim().toUpperCase() || 'VND',
      tracking_code: String(obj.tracking_code || '').trim(),
      weight: String(obj.weight || '').trim(),
      note: String(obj.note || '').trim(),
    };
  } catch {
    return null;
  }
}

function serializeIntlShipping(input?: Partial<IntlShipping> | null): string {
  if (!input) return '';
  const status: IntlShippingStatus =
    input.status === 'billed' || input.status === 'paid' ? input.status : 'pending';
  const rawAmt = input.amount;
  const amount =
    rawAmt !== null && rawAmt !== undefined && String(rawAmt) !== '' && Number.isFinite(Number(rawAmt)) && Number(rawAmt) >= 0
      ? Number(rawAmt)
      : null;
  return JSON.stringify({
    status,
    amount,
    currency: String(input.currency || 'VND').trim().toUpperCase() || 'VND',
    tracking_code: String(input.tracking_code || '').trim(),
    weight: String(input.weight || '').trim(),
    note: String(input.note || '').trim(),
  });
}

export async function listInvoices(db: D1Database): Promise<InvoiceSummary[]> {
  await ensureExtraColumns(db);
  const { results } = await db
    .prepare(
      `SELECT
        i.*,
        COALESCE((SELECT COUNT(*) FROM invoice_items it WHERE it.invoice_id = i.id), 0) AS item_count,
        COALESCE((SELECT COUNT(*) FROM invoice_attachments ia WHERE ia.invoice_id = i.id), 0) AS attachment_count,
        COALESCE((
          SELECT SUM(it.quantity * it.unit_price_foreign * COALESCE(it.exchange_rate, i.exchange_rate))
          FROM invoice_items it WHERE it.invoice_id = i.id
        ), 0) AS total_vnd,
        COALESCE((
          SELECT SUM(it.quantity * it.unit_price_foreign)
          FROM invoice_items it WHERE it.invoice_id = i.id
        ), 0) AS total_foreign
      FROM invoices i
      ORDER BY i.updated_at DESC`,
    )
    .all<InvoiceSummary>();

  return (results ?? []).map((row) => ({
    ...row,
    intl_shipping: parseIntlShipping(row.intl_shipping_json),
  }));
}

async function loadInvoiceRelations(db: D1Database, invoice: InvoiceRow): Promise<InvoiceDetail> {
  const [itemsRes, attRes] = await Promise.all([
    db
      .prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order ASC')
      .bind(invoice.id)
      .all<InvoiceItemRow>(),
    db
      .prepare(
        'SELECT id, invoice_id, kind, caption, mime_type, size_bytes, sort_order, created_at FROM invoice_attachments WHERE invoice_id = ? ORDER BY sort_order ASC, created_at ASC',
      )
      .bind(invoice.id)
      .all<AttachmentMetaRow>(),
  ]);

  return {
    ...invoice,
    intl_shipping: parseIntlShipping(invoice.intl_shipping_json),
    items: itemsRes.results ?? [],
    attachments: attRes.results ?? [],
  };
}

export async function getInvoiceById(db: D1Database, id: string): Promise<InvoiceDetail | null> {
  await ensureExtraColumns(db);
  const row = await db.prepare('SELECT * FROM invoices WHERE id = ?').bind(id).first<InvoiceRow>();
  if (!row) return null;
  return loadInvoiceRelations(db, row);
}

export async function getActiveInvoiceByToken(
  db: D1Database,
  token: string,
): Promise<InvoiceDetail | null> {
  await ensureExtraColumns(db);
  const row = await db
    .prepare('SELECT * FROM invoices WHERE token = ? AND is_active = 1')
    .bind(token)
    .first<InvoiceRow>();
  if (!row) return null;
  return loadInvoiceRelations(db, row);
}

function normalizeItems(invoiceId: string, items: InvoiceInput['items']) {
  return items.map((item, idx) => ({
    id: crypto.randomUUID(),
    invoice_id: invoiceId,
    sort_order: idx,
    name: String(item.name || '').trim(),
    product_url: sanitizeHttpUrl(String(item.product_url || '')),
    quantity: Number.isFinite(Number(item.quantity)) && Number(item.quantity) >= 0 ? Number(item.quantity) : 1,
    unit_price_foreign:
      Number.isFinite(Number(item.unit_price_foreign)) && Number(item.unit_price_foreign) >= 0
        ? Number(item.unit_price_foreign)
        : 0,
    currency: item.currency ? String(item.currency).trim().toUpperCase() : null,
    exchange_rate:
      item.exchange_rate !== null &&
      item.exchange_rate !== undefined &&
      Number.isFinite(Number(item.exchange_rate)) &&
      Number(item.exchange_rate) > 0
        ? Number(item.exchange_rate)
        : null,
    note: String(item.note || '').trim(),
  }));
}

export async function createInvoice(db: D1Database, input: InvoiceInput): Promise<InvoiceDetail> {
  await ensureExtraColumns(db);
  const id = crypto.randomUUID();
  const token = generateToken(24);
  const ts = nowIso();
  const code = (input.code || '').trim() || `MH-${ts.slice(2, 10).replace(/-/g, '')}-${token.slice(0, 4).toUpperCase()}`;
  const currency = (input.currency || 'JPY').trim().toUpperCase();
  const rawRate = Number(input.exchange_rate);
  const exchangeRate = Number.isFinite(rawRate) && rawRate >= 0 ? rawRate : 0;
  const intlShippingJson = serializeIntlShipping(input.intl_shipping);
  const rawGrand = input.grand_total_vnd;
  const grandTotalVnd =
    rawGrand !== null && rawGrand !== undefined && Number.isFinite(Number(rawGrand)) && Number(rawGrand) >= 0
      ? Number(rawGrand)
      : null;
  const isActive = input.is_active === false ? 0 : 1;

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO invoices (id, token, code, customer_label, currency, exchange_rate, note, intl_shipping_json, grand_total_vnd, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        token,
        code,
        input.customer_label.trim(),
        currency,
        exchangeRate,
        (input.note || '').trim(),
        intlShippingJson,
        grandTotalVnd,
        isActive,
        ts,
        ts,
      ),
  ];

  const items = normalizeItems(id, input.items || []);
  for (const item of items) {
    if (!item.name) continue;
    statements.push(
      db
        .prepare(
          `INSERT INTO invoice_items (id, invoice_id, sort_order, name, product_url, quantity, unit_price_foreign, currency, exchange_rate, note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          item.id,
          item.invoice_id,
          item.sort_order,
          item.name,
          item.product_url,
          item.quantity,
          item.unit_price_foreign,
          item.currency,
          item.exchange_rate,
          item.note,
        ),
    );
  }

  await db.batch(statements);
  const created = await getInvoiceById(db, id);
  if (!created) throw new Error('Failed to load created invoice');
  return created;
}

export async function updateInvoice(
  db: D1Database,
  id: string,
  input: InvoiceInput,
): Promise<InvoiceDetail | null> {
  await ensureExtraColumns(db);
  const existing = await db
    .prepare('SELECT id, updated_at FROM invoices WHERE id = ?')
    .bind(id)
    .first<{ id: string; updated_at: string }>();
  if (!existing) return null;

  if (input.expected_updated_at && existing.updated_at !== input.expected_updated_at) {
    const err = new Error('CONFLICT') as Error & { code?: string };
    err.code = 'CONFLICT';
    throw err;
  }

  const ts = nowIso();
  const currency = (input.currency || 'JPY').trim().toUpperCase();
  const rawRate = Number(input.exchange_rate);
  const exchangeRate = Number.isFinite(rawRate) && rawRate >= 0 ? rawRate : 0;
  const intlShippingJson = serializeIntlShipping(input.intl_shipping);
  const rawGrand = input.grand_total_vnd;
  const grandTotalVnd =
    rawGrand !== null && rawGrand !== undefined && Number.isFinite(Number(rawGrand)) && Number(rawGrand) >= 0
      ? Number(rawGrand)
      : null;
  const isActive = input.is_active === false ? 0 : 1;

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE invoices
         SET code = ?, customer_label = ?, currency = ?, exchange_rate = ?, note = ?, intl_shipping_json = ?, grand_total_vnd = ?, is_active = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        (input.code || '').trim(),
        input.customer_label.trim(),
        currency,
        exchangeRate,
        (input.note || '').trim(),
        intlShippingJson,
        grandTotalVnd,
        isActive,
        ts,
        id,
      ),
    db.prepare('DELETE FROM invoice_items WHERE invoice_id = ?').bind(id),
  ];

  const items = normalizeItems(id, input.items || []);
  for (const item of items) {
    if (!item.name) continue;
    statements.push(
      db
        .prepare(
          `INSERT INTO invoice_items (id, invoice_id, sort_order, name, product_url, quantity, unit_price_foreign, currency, exchange_rate, note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          item.id,
          item.invoice_id,
          item.sort_order,
          item.name,
          item.product_url,
          item.quantity,
          item.unit_price_foreign,
          item.currency,
          item.exchange_rate,
          item.note,
        ),
    );
  }

  await db.batch(statements);
  return getInvoiceById(db, id);
}

export async function deleteInvoice(db: D1Database, id: string): Promise<boolean> {
  const existing = await db.prepare('SELECT id FROM invoices WHERE id = ?').bind(id).first<{ id: string }>();
  if (!existing) return false;

  await db.batch([
    db.prepare('DELETE FROM invoice_attachments WHERE invoice_id = ?').bind(id),
    db.prepare('DELETE FROM invoice_items WHERE invoice_id = ?').bind(id),
    db.prepare('DELETE FROM invoices WHERE id = ?').bind(id),
  ]);
  return true;
}

export async function rotateInvoiceToken(db: D1Database, id: string): Promise<string | null> {
  const newToken = generateToken(24);
  const res = await db
    .prepare('UPDATE invoices SET token = ?, updated_at = ? WHERE id = ?')
    .bind(newToken, nowIso(), id)
    .run();
  if ((res.meta?.changes ?? 0) === 0) return null;
  return newToken;
}

export async function toggleInvoiceActive(
  db: D1Database,
  id: string,
  isActive: boolean,
): Promise<boolean> {
  const res = await db
    .prepare('UPDATE invoices SET is_active = ?, updated_at = ? WHERE id = ?')
    .bind(isActive ? 1 : 0, nowIso(), id)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function addAttachment(
  db: D1Database,
  invoiceId: string,
  input: AttachmentInput,
  sizeBytes: number,
): Promise<AttachmentMetaRow | null> {
  const existing = await db.prepare('SELECT id FROM invoices WHERE id = ?').bind(invoiceId).first<{ id: string }>();
  if (!existing) return null;

  const id = crypto.randomUUID();
  const ts = nowIso();
  const kind: AttachmentKind =
    input.kind === 'product' ? 'product' : input.kind === 'shipping' ? 'shipping' : 'bill';
  const caption = (input.caption || '').trim();

  await db
    .prepare(
      `INSERT INTO invoice_attachments (id, invoice_id, kind, caption, mime_type, size_bytes, data_base64, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    )
    .bind(id, invoiceId, kind, caption, input.mime_type, sizeBytes, input.data_base64, ts)
    .run();

  return {
    id,
    invoice_id: invoiceId,
    kind,
    caption,
    mime_type: input.mime_type,
    size_bytes: sizeBytes,
    sort_order: 0,
    created_at: ts,
  };
}

export async function updateAttachment(
  db: D1Database,
  attachmentId: string,
  input: { caption?: string; kind?: AttachmentKind },
): Promise<AttachmentMetaRow | null> {
  const existing = await db
    .prepare(
      'SELECT id, invoice_id, kind, caption, mime_type, size_bytes, sort_order, created_at FROM invoice_attachments WHERE id = ?',
    )
    .bind(attachmentId)
    .first<AttachmentMetaRow>();
  if (!existing) return null;

  const kind: AttachmentKind =
    input.kind === 'product' || input.kind === 'shipping' || input.kind === 'bill'
      ? input.kind
      : existing.kind;
  const caption =
    input.caption !== undefined ? String(input.caption).trim() : existing.caption;
  await db
    .prepare('UPDATE invoice_attachments SET kind = ?, caption = ? WHERE id = ?')
    .bind(kind, caption, attachmentId)
    .run();

  return {
    ...existing,
    kind,
    caption,
  };
}

export async function deleteAttachment(db: D1Database, attachmentId: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM invoice_attachments WHERE id = ?').bind(attachmentId).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function getAttachmentById(
  db: D1Database,
  attachmentId: string,
): Promise<AttachmentFullRow | null> {
  const row = await db
    .prepare('SELECT * FROM invoice_attachments WHERE id = ?')
    .bind(attachmentId)
    .first<AttachmentFullRow>();
  return row ?? null;
}

export async function getAttachmentForActiveToken(
  db: D1Database,
  token: string,
  attachmentId: string,
): Promise<AttachmentFullRow | null> {
  const row = await db
    .prepare(
      `SELECT ia.*
       FROM invoice_attachments ia
       INNER JOIN invoices i ON i.id = ia.invoice_id
       WHERE ia.id = ? AND i.token = ? AND i.is_active = 1`,
    )
    .bind(attachmentId, token)
    .first<AttachmentFullRow>();
  return row ?? null;
}
