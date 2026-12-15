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
  updateAttachment,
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

function withSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function htmlResponse(html: string, status = 200, extraHeaders?: Record<string, string>): Response {
  return withSecurityHeaders(
    new Response(html, {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        ...extraHeaders,
      },
    }),
  );
}

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return withSecurityHeaders(
    new Response(JSON.stringify(data), {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...extraHeaders,
      },
    }),
  );
}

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

async function isAuthenticated(request: Request, env: Env): Promise<boolean> {
  if (!env.ADMIN_PASSWORD) return false;
  const token = parseCookie(request.headers.get('cookie') ?? undefined, SESSION_COOKIE);
  if (!token) return false;
  return verifySessionToken(token, getSessionSecret(env));
}

async function readJson<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

export const onRequest: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  // GET /
  if (method === 'GET' && path === '/') {
    return htmlResponse(renderNotFoundPage(), 404);
  }

  // GET /v/:token/img/:attId
  const imgMatch = path.match(/^\/v\/([^/]+)\/img\/([^/]+)$/);
  if (method === 'GET' && imgMatch) {
    const token = decodeURIComponent(imgMatch[1]);
    const attId = decodeURIComponent(imgMatch[2]);
    if (!isValidTokenFormat(token) || !attId) {
      return withSecurityHeaders(new Response('Not found', { status: 404 }));
    }
    const att = await getAttachmentForActiveToken(env.DB, token, attId);
    if (!att) {
      return withSecurityHeaders(new Response('Not found', { status: 404 }));
    }
    const bytes = base64ToBytes(att.data_base64);
    return withSecurityHeaders(
      new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': att.mime_type,
          'Cache-Control': 'private, max-age=300',
          'Content-Disposition': 'inline',
        },
      }),
    );
  }

  // GET /v/:token
  const viewMatch = path.match(/^\/v\/([^/]+)$/);
  if (method === 'GET' && viewMatch) {
    const token = decodeURIComponent(viewMatch[1]);
    if (!isValidTokenFormat(token)) {
      return htmlResponse(renderNotFoundPage(), 404);
    }
    const invoice = await getActiveInvoiceByToken(env.DB, token);
    if (!invoice) {
      return htmlResponse(renderNotFoundPage(), 404);
    }
    return htmlResponse(renderCustomerInvoicePage(invoice), 200, {
      'Cache-Control': 'private, no-store',
    });
  }

  // GET /admin
  if (method === 'GET' && (path === '/admin' || path === '/admin/')) {
    return htmlResponse(renderAdminPage(), 200, { 'Cache-Control': 'no-store' });
  }

  // Admin Auth API
  if (method === 'GET' && path === '/api/admin/me') {
    const authed = await isAuthenticated(request, env);
    return jsonResponse({ authenticated: authed });
  }

  if (method === 'POST' && path === '/api/admin/login') {
    if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.trim().length === 0) {
      return jsonResponse(
        { error: 'Chưa cấu hình ADMIN_PASSWORD trong biến môi trường (.dev.vars hoặc Cloudflare Pages).' },
        500,
      );
    }
    const body = await readJson<{ password?: string }>(request);
    if (!body) return jsonResponse({ error: 'Dữ liệu không hợp lệ.' }, 400);

    const ok = await timingSafeStringEqual(String(body.password || ''), env.ADMIN_PASSWORD);
    if (!ok) return jsonResponse({ error: 'Mật khẩu không đúng.' }, 401);

    const sessionToken = await createSessionToken(getSessionSecret(env));
    const isHttps = url.protocol === 'https:';
    return jsonResponse({ ok: true }, 200, {
      'Set-Cookie': buildCookieHeader(sessionToken, 604800, isHttps),
    });
  }

  if (method === 'POST' && path === '/api/admin/logout') {
    const isHttps = url.protocol === 'https:';
    return jsonResponse({ ok: true }, 200, {
      'Set-Cookie': buildCookieHeader('', 0, isHttps),
    });
  }

  // Protected Admin APIs
  if (path.startsWith('/api/admin/')) {
    if (!(await isAuthenticated(request, env))) {
      return jsonResponse({ error: 'Chưa đăng nhập.' }, 401);
    }

    // /api/admin/invoices
    if (path === '/api/admin/invoices') {
      if (method === 'GET') {
        const invoices = await listInvoices(env.DB);
        return jsonResponse({ invoices });
      }
      if (method === 'POST') {
        const body = await readJson<InvoiceInput>(request);
        if (!body) return jsonResponse({ error: 'JSON không hợp lệ.' }, 400);
        if (!body.customer_label || !String(body.customer_label).trim()) {
          return jsonResponse({ error: 'Vui lòng nhập tên hoặc mã khách hàng.' }, 400);
        }
        if (!Array.isArray(body.items) || body.items.length === 0) {
          return jsonResponse({ error: 'Hóa đơn cần ít nhất 1 sản phẩm.' }, 400);
        }
        const invoice = await createInvoice(env.DB, body);
        return jsonResponse({ invoice }, 201);
      }
    }

    // /api/admin/invoices/:id/rotate-token
    const rotateMatch = path.match(/^\/api\/admin\/invoices\/([^/]+)\/rotate-token$/);
    if (method === 'POST' && rotateMatch) {
      const token = await rotateInvoiceToken(env.DB, decodeURIComponent(rotateMatch[1]));
      if (!token) return jsonResponse({ error: 'Không tìm thấy hóa đơn.' }, 404);
      return jsonResponse({ token });
    }

    // /api/admin/invoices/:id/toggle-active
    const toggleMatch = path.match(/^\/api\/admin\/invoices\/([^/]+)\/toggle-active$/);
    if (method === 'POST' && toggleMatch) {
      const body = await readJson<{ is_active?: boolean }>(request);
      if (!body) return jsonResponse({ error: 'JSON không hợp lệ.' }, 400);
      const isActive = Boolean(body.is_active);
      const ok = await toggleInvoiceActive(env.DB, decodeURIComponent(toggleMatch[1]), isActive);
      if (!ok) return jsonResponse({ error: 'Không tìm thấy hóa đơn.' }, 404);
      return jsonResponse({ ok: true, is_active: isActive ? 1 : 0 });
    }

    // /api/admin/invoices/:id/attachments
    const addAttMatch = path.match(/^\/api\/admin\/invoices\/([^/]+)\/attachments$/);
    if (method === 'POST' && addAttMatch) {
      const body = await readJson<AttachmentInput>(request);
      if (!body) return jsonResponse({ error: 'JSON không hợp lệ.' }, 400);
      if (!ALLOWED_IMAGE_TYPES.has(body.mime_type)) {
        return jsonResponse({ error: 'Chỉ hỗ trợ ảnh JPEG, PNG hoặc WebP.' }, 400);
      }
      const b64 = String(body.data_base64 || '').trim();
      if (!b64 || b64.length > 960_000) {
        return jsonResponse({ error: 'Ảnh quá lớn (tối đa 700 KB sau khi nén).' }, 400);
      }
      let bytes: Uint8Array;
      try {
        bytes = base64ToBytes(b64);
      } catch {
        return jsonResponse({ error: 'Dữ liệu ảnh base64 không hợp lệ.' }, 400);
      }
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
        return jsonResponse({ error: 'Ảnh quá lớn (tối đa 700 KB).' }, 400);
      }
      const att = await addAttachment(
        env.DB,
        decodeURIComponent(addAttMatch[1]),
        body,
        bytes.byteLength,
      );
      if (!att) return jsonResponse({ error: 'Không tìm thấy hóa đơn.' }, 404);
      return jsonResponse({ attachment: att }, 201);
    }

    // /api/admin/invoices/:id
    const invMatch = path.match(/^\/api\/admin\/invoices\/([^/]+)$/);
    if (invMatch) {
      const id = decodeURIComponent(invMatch[1]);
      if (method === 'GET') {
        const invoice = await getInvoiceById(env.DB, id);
        if (!invoice) return jsonResponse({ error: 'Không tìm thấy hóa đơn.' }, 404);
        return jsonResponse({ invoice });
      }
      if (method === 'PUT') {
        const body = await readJson<InvoiceInput>(request);
        if (!body) return jsonResponse({ error: 'JSON không hợp lệ.' }, 400);
        if (!body.customer_label || !String(body.customer_label).trim()) {
          return jsonResponse({ error: 'Vui lòng nhập tên hoặc mã khách hàng.' }, 400);
        }
        try {
          const invoice = await updateInvoice(env.DB, id, body);
          if (!invoice) return jsonResponse({ error: 'Không tìm thấy hóa đơn.' }, 404);
          return jsonResponse({ invoice });
        } catch (err) {
          if (err && typeof err === 'object' && 'code' in err && err.code === 'CONFLICT') {
            return jsonResponse(
              {
                error: 'Hóa đơn đã được cập nhật ở nơi khác. Đang tải lại bản mới nhất...',
                code: 'CONFLICT',
              },
              409,
            );
          }
          throw err;
        }
      }
      if (method === 'DELETE') {
        const ok = await deleteInvoice(env.DB, id);
        if (!ok) return jsonResponse({ error: 'Không tìm thấy hóa đơn.' }, 404);
        return jsonResponse({ ok: true });
      }
    }

    // /api/admin/attachments/:attId
    const attMatch = path.match(/^\/api\/admin\/attachments\/([^/]+)$/);
    if (attMatch) {
      const attId = decodeURIComponent(attMatch[1]);
      if (method === 'GET') {
        const att = await getAttachmentById(env.DB, attId);
        if (!att) return withSecurityHeaders(new Response('Not found', { status: 404 }));
        const bytes = base64ToBytes(att.data_base64);
        return withSecurityHeaders(
          new Response(bytes, {
            status: 200,
            headers: {
              'Content-Type': att.mime_type,
              'Cache-Control': 'private, max-age=300',
              'Content-Disposition': 'inline',
            },
          }),
        );
      }
      if (method === 'PATCH' || method === 'PUT') {
        const body = await readJson<{ caption?: string; kind?: 'bill' | 'shipping' | 'product' }>(request);
        if (!body) return jsonResponse({ error: 'JSON không hợp lệ.' }, 400);
        const att = await updateAttachment(env.DB, decodeURIComponent(attMatch[1]), body);
        if (!att) return jsonResponse({ error: 'Không tìm thấy ảnh.' }, 404);
        return jsonResponse({ attachment: att });
      }
      if (method === 'DELETE') {
        const ok = await deleteAttachment(env.DB, attId);
        if (!ok) return jsonResponse({ error: 'Không tìm thấy ảnh.' }, 404);
        return jsonResponse({ ok: true });
      }
    }

    return jsonResponse({ error: 'Not found' }, 404);
  }

  return htmlResponse(renderNotFoundPage(), 404);
};
