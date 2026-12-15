import { Hono } from 'hono';
import { handle } from 'hono/cloudflare-pages';
import {
  addAttachment,
  createInvoice,
  deleteAttachment,
  deleteInvoice,
  getActiveInvoiceByToken,
  getAttachmentById,
  getAttachmentForActiveToken,
  getInvoiceById,
  listInvoices,
  rotateInvoiceToken,
  toggleInvoiceActive,
  updateInvoice,
} from './_lib/db';
import {
  renderAdminPage,
  renderCustomerInvoicePage,
  renderNotFoundPage,
} from './_lib/render';
import {
  base64ToBytes,
  createSessionToken,
  getSessionSecret,
  isValidTokenFormat,
  parseCookie,
  timingSafeStringEqual,
  verifySessionToken,
} from './_lib/security';
import type { AttachmentInput, Env, InvoiceInput } from './_lib/types';

const SESSION_COOKIE = 'muaho_session';
const MAX_IMAGE_BYTES = 700 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const app = new Hono<{ Bindings: Env }>();

// Global security & privacy headers
app.use('*', async (c, next) => {
  await next();
  c.header('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
});

function buildCookieHeader(value: string, maxAge: number, isHttps: boolean): string {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(value)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

async function isAuthenticated(c: { req: { header: (name: string) => string | undefined }; env: Env }): Promise<boolean> {
  if (!c.env.ADMIN_PASSWORD) return false;
  const token = parseCookie(c.req.header('cookie'), SESSION_COOKIE);
  if (!token) return false;
  return verifySessionToken(token, getSessionSecret(c.env));
}

// Public routes
app.get('/', (c) => {
  return c.html(renderNotFoundPage(), 404);
});

app.get('/v/:token', async (c) => {
  const token = c.req.param('token');
  if (!isValidTokenFormat(token)) {
    return c.html(renderNotFoundPage(), 404);
  }
  const invoice = await getActiveInvoiceByToken(c.env.DB, token);
  if (!invoice) {
    return c.html(renderNotFoundPage(), 404);
  }
  c.header('Cache-Control', 'private, no-store');
  return c.html(renderCustomerInvoicePage(invoice), 200);
});

app.get('/v/:token/img/:attId', async (c) => {
  const token = c.req.param('token');
  const attId = c.req.param('attId');
  if (!isValidTokenFormat(token) || !attId) {
    return c.text('Not found', 404);
  }
  const att = await getAttachmentForActiveToken(c.env.DB, token, attId);
  if (!att) {
    return c.text('Not found', 404);
  }
  const bytes = base64ToBytes(att.data_base64);
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': att.mime_type,
      'Cache-Control': 'private, max-age=300',
      'Content-Disposition': 'inline',
      'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

// Admin UI
app.get('/admin', (c) => {
  c.header('Cache-Control', 'no-store');
  return c.html(renderAdminPage(), 200);
});

// Admin Auth API
app.get('/api/admin/me', async (c) => {
  const authed = await isAuthenticated(c);
  return c.json({ authenticated: authed });
});

app.post('/api/admin/login', async (c) => {
  if (!c.env.ADMIN_PASSWORD || c.env.ADMIN_PASSWORD.trim().length === 0) {
    return c.json(
      { error: 'Chưa cấu hình ADMIN_PASSWORD trong biến môi trường (.dev.vars hoặc Cloudflare Pages).' },
      500,
    );
  }

  let body: { password?: string } = {};
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Dữ liệu không hợp lệ.' }, 400);
  }

  const password = String(body.password || '');
  const ok = await timingSafeStringEqual(password, c.env.ADMIN_PASSWORD);
  if (!ok) {
    return c.json({ error: 'Mật khẩu không đúng.' }, 401);
  }

  const sessionToken = await createSessionToken(getSessionSecret(c.env));
  const isHttps = new URL(c.req.url).protocol === 'https:';
  c.header('Set-Cookie', buildCookieHeader(sessionToken, 604800, isHttps));
  return c.json({ ok: true });
});

app.post('/api/admin/logout', (c) => {
  const isHttps = new URL(c.req.url).protocol === 'https:';
  c.header('Set-Cookie', buildCookieHeader('', 0, isHttps));
  return c.json({ ok: true });
});

// Auth middleware for protected Admin APIs
app.use('/api/admin/invoices/*', async (c, next) => {
  if (!(await isAuthenticated(c))) {
    return c.json({ error: 'Chưa đăng nhập.' }, 401);
  }
  await next();
});
app.use('/api/admin/invoices', async (c, next) => {
  if (!(await isAuthenticated(c))) {
    return c.json({ error: 'Chưa đăng nhập.' }, 401);
  }
  await next();
});
app.use('/api/admin/attachments/*', async (c, next) => {
  if (!(await isAuthenticated(c))) {
    return c.json({ error: 'Chưa đăng nhập.' }, 401);
  }
  await next();
});

// Admin Invoices CRUD
app.get('/api/admin/invoices', async (c) => {
  const invoices = await listInvoices(c.env.DB);
  return c.json({ invoices });
});

app.get('/api/admin/invoices/:id', async (c) => {
  const invoice = await getInvoiceById(c.env.DB, c.req.param('id'));
  if (!invoice) return c.json({ error: 'Không tìm thấy hóa đơn.' }, 404);
  return c.json({ invoice });
});

app.post('/api/admin/invoices', async (c) => {
  let body: InvoiceInput;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON không hợp lệ.' }, 400);
  }

  if (!body.customer_label || !String(body.customer_label).trim()) {
    return c.json({ error: 'Vui lòng nhập tên hoặc mã khách hàng.' }, 400);
  }
  if (!Array.isArray(body.items) || body.items.length === 0) {
    return c.json({ error: 'Hóa đơn cần ít nhất 1 sản phẩm.' }, 400);
  }

  const invoice = await createInvoice(c.env.DB, body);
  return c.json({ invoice }, 201);
});

app.put('/api/admin/invoices/:id', async (c) => {
  let body: InvoiceInput;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON không hợp lệ.' }, 400);
  }

  if (!body.customer_label || !String(body.customer_label).trim()) {
    return c.json({ error: 'Vui lòng nhập tên hoặc mã khách hàng.' }, 400);
  }

  const invoice = await updateInvoice(c.env.DB, c.req.param('id'), body);
  if (!invoice) return c.json({ error: 'Không tìm thấy hóa đơn.' }, 404);
  return c.json({ invoice });
});

app.delete('/api/admin/invoices/:id', async (c) => {
  const ok = await deleteInvoice(c.env.DB, c.req.param('id'));
  if (!ok) return c.json({ error: 'Không tìm thấy hóa đơn.' }, 404);
  return c.json({ ok: true });
});

app.post('/api/admin/invoices/:id/rotate-token', async (c) => {
  const token = await rotateInvoiceToken(c.env.DB, c.req.param('id'));
  if (!token) return c.json({ error: 'Không tìm thấy hóa đơn.' }, 404);
  return c.json({ token });
});

app.post('/api/admin/invoices/:id/toggle-active', async (c) => {
  let body: { is_active?: boolean } = {};
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON không hợp lệ.' }, 400);
  }
  const isActive = Boolean(body.is_active);
  const ok = await toggleInvoiceActive(c.env.DB, c.req.param('id'), isActive);
  if (!ok) return c.json({ error: 'Không tìm thấy hóa đơn.' }, 404);
  return c.json({ ok: true, is_active: isActive ? 1 : 0 });
});

// Admin Attachments
app.post('/api/admin/invoices/:id/attachments', async (c) => {
  let body: AttachmentInput;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON không hợp lệ.' }, 400);
  }

  if (!ALLOWED_IMAGE_TYPES.has(body.mime_type)) {
    return c.json({ error: 'Chỉ hỗ trợ ảnh JPEG, PNG hoặc WebP.' }, 400);
  }
  const b64 = String(body.data_base64 || '').trim();
  if (!b64 || b64.length > 960_000) {
    return c.json({ error: 'Ảnh quá lớn (tối đa 700 KB sau khi nén).' }, 400);
  }

  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(b64);
  } catch {
    return c.json({ error: 'Dữ liệu ảnh base64 không hợp lệ.' }, 400);
  }

  if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
    return c.json({ error: 'Ảnh quá lớn (tối đa 700 KB).' }, 400);
  }

  const att = await addAttachment(c.env.DB, c.req.param('id'), body, bytes.byteLength);
  if (!att) return c.json({ error: 'Không tìm thấy hóa đơn.' }, 404);
  return c.json({ attachment: att }, 201);
});

app.get('/api/admin/attachments/:attId', async (c) => {
  const att = await getAttachmentById(c.env.DB, c.req.param('attId'));
  if (!att) return c.text('Not found', 404);
  const bytes = base64ToBytes(att.data_base64);
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': att.mime_type,
      'Cache-Control': 'private, max-age=300',
      'Content-Disposition': 'inline',
    },
  });
});

app.delete('/api/admin/attachments/:attId', async (c) => {
  const ok = await deleteAttachment(c.env.DB, c.req.param('attId'));
  if (!ok) return c.json({ error: 'Không tìm thấy ảnh.' }, 404);
  return c.json({ ok: true });
});

app.notFound((c) => {
  return c.html(renderNotFoundPage(), 404);
});

export const onRequest = handle(app);
