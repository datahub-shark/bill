#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  let envPath = path.join(ROOT_DIR, '.env.remote');
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--env' && argv[i + 1]) {
      envPath = path.resolve(argv[i + 1]);
      i++;
    } else {
      rest.push(argv[i]);
    }
  }
  return { envPath, cmd: rest[0], args: rest.slice(1) };
}

function loadConfig(envPath) {
  const vars = {};
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx === -1) continue;
      const k = trimmed.slice(0, idx).trim();
      const v = trimmed.slice(idx + 1).trim();
      vars[k] = v;
    }
  }
  const siteUrl = (process.env.SITE_URL || vars.SITE_URL || 'https://bill-e5a.pages.dev').replace(/\/+$/, '');
  const password = process.env.ADMIN_PASSWORD || vars.ADMIN_PASSWORD || '';
  if (!password) {
    console.error(`Lỗi: Chưa điền ADMIN_PASSWORD trong ${envPath}`);
    process.exit(1);
  }
  return { siteUrl, password };
}

async function login(siteUrl, password) {
  const res = await fetch(`${siteUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Đăng nhập thất bại (${res.status})`);
  }
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) throw new Error('Không nhận được cookie phiên đăng nhập.');
  return setCookie.split(';')[0];
}

async function api(siteUrl, cookie, reqPath, opts = {}) {
  const res = await fetch(`${siteUrl}${reqPath}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookie,
      ...(opts.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `API lỗi ${res.status} (${reqPath})`);
  }
  return data;
}

async function resolveInvoiceId(siteUrl, cookie, idOrCode) {
  const { invoices } = await api(siteUrl, cookie, '/api/admin/invoices');
  const q = idOrCode.trim().toLowerCase();
  const found = invoices.find(
    (inv) => inv.id.toLowerCase() === q || (inv.code || '').toLowerCase() === q,
  );
  if (!found) {
    throw new Error(`Không tìm thấy hóa đơn với ID/mã: ${idOrCode}`);
  }
  return found.id;
}

function prepareImage(filePath) {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Không tìm thấy file ảnh: ${absPath}`);
  }
  const ext = path.extname(absPath).toLowerCase();
  const mimeMap = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
  };
  const stat = fs.statSync(absPath);
  const maxBytes = 650 * 1024;

  if (mimeMap[ext] && stat.size <= maxBytes) {
    return {
      mime_type: mimeMap[ext],
      data_base64: fs.readFileSync(absPath).toString('base64'),
    };
  }

  // Resize & compress to JPEG via Windows PowerShell System.Drawing
  const tmpOut = path.join(os.tmpdir(), `muaho_${Date.now()}_${Math.random().toString(36).slice(2)}.jpg`);
  const psScript = `
    Add-Type -AssemblyName System.Drawing
    $img = [System.Drawing.Image]::FromFile('${absPath.replace(/'/g, "''")}')
    $max = 1600
    $w = $img.Width; $h = $img.Height
    if ($w -gt $max -or $h -gt $max) {
      if ($w -ge $h) { $h = [int]([double]$h * $max / $w); $w = $max }
      else { $w = [int]([double]$w * $max / $h); $h = $max }
    }
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($img, 0, 0, $w, $h)
    $enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
    $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
    $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, 82L)
    $bmp.Save('${tmpOut.replace(/'/g, "''")}', $enc, $ep)
    $g.Dispose(); $bmp.Dispose(); $img.Dispose()
  `;
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], { stdio: 'pipe' });
    const b64 = fs.readFileSync(tmpOut).toString('base64');
    return { mime_type: 'image/jpeg', data_base64: b64 };
  } finally {
    if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
  }
}

async function uploadAttachments(siteUrl, cookie, invoiceId, attachments) {
  const uploaded = [];
  for (const att of attachments || []) {
    const img = prepareImage(att.path);
    const res = await api(siteUrl, cookie, `/api/admin/invoices/${invoiceId}/attachments`, {
      method: 'POST',
      body: JSON.stringify({
        kind: att.kind === 'product' ? 'product' : att.kind === 'shipping' ? 'shipping' : 'bill',
        caption: att.caption || '',
        mime_type: img.mime_type,
        data_base64: img.data_base64,
      }),
    });
    uploaded.push(res.attachment);
  }
  return uploaded;
}

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(path.resolve(filePath), 'utf8').replace(/^\uFEFF/, ''));
}

async function main() {
  const { envPath, cmd, args } = parseArgs(process.argv.slice(2));
  if (!cmd) {
    console.log('Cách dùng: node scripts/invoice-cli.mjs [--env path] <list|get|create|update|attach|delete> ...');
    process.exit(1);
  }

  const { siteUrl, password } = loadConfig(envPath);
  const cookie = await login(siteUrl, password);

  if (cmd === 'list') {
    const q = (args[0] || '').trim().toLowerCase();
    const { invoices } = await api(siteUrl, cookie, '/api/admin/invoices');
    const filtered = q
      ? invoices.filter(
          (i) =>
            (i.code || '').toLowerCase().includes(q) ||
            (i.customer_label || '').toLowerCase().includes(q),
        )
      : invoices;
    console.log(
      JSON.stringify(
        filtered.map((i) => ({
          id: i.id,
          code: i.code,
          customer_label: i.customer_label,
          currency: i.currency,
          exchange_rate: i.exchange_rate,
          total_foreign: i.total_foreign,
          total_vnd: Math.round(i.total_vnd),
          item_count: i.item_count,
          attachment_count: i.attachment_count,
          is_active: Boolean(i.is_active),
          url: `${siteUrl}/v/${i.token}`,
        })),
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === 'get') {
    if (!args[0]) throw new Error('Thiếu <id-or-code>');
    const id = await resolveInvoiceId(siteUrl, cookie, args[0]);
    const { invoice } = await api(siteUrl, cookie, `/api/admin/invoices/${id}`);
    console.log(JSON.stringify({ ...invoice, url: `${siteUrl}/v/${invoice.token}` }, null, 2));
    return;
  }

  if (cmd === 'create') {
    if (!args[0]) throw new Error('Thiếu <json-file>');
    const payload = readJsonFile(args[0]);
    const attachments = payload.attachments || [];
    delete payload.attachments;
    const { invoice } = await api(siteUrl, cookie, '/api/admin/invoices', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const uploaded = await uploadAttachments(siteUrl, cookie, invoice.id, attachments);
    console.log(
      JSON.stringify(
        {
          id: invoice.id,
          code: invoice.code,
          customer_label: invoice.customer_label,
          url: `${siteUrl}/v/${invoice.token}`,
          uploaded_attachments: uploaded.length,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === 'update') {
    if (!args[0] || !args[1]) throw new Error('Thiếu <id-or-code> <json-file>');
    const id = await resolveInvoiceId(siteUrl, cookie, args[0]);
    const payload = readJsonFile(args[1]);
    const attachments = payload.attachments || [];
    delete payload.attachments;
    const { invoice } = await api(siteUrl, cookie, `/api/admin/invoices/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    const uploaded = await uploadAttachments(siteUrl, cookie, invoice.id, attachments);
    console.log(
      JSON.stringify(
        {
          id: invoice.id,
          code: invoice.code,
          customer_label: invoice.customer_label,
          url: `${siteUrl}/v/${invoice.token}`,
          uploaded_attachments: uploaded.length,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === 'attach') {
    if (!args[0] || !args[1] || !args[2]) {
      throw new Error('Thiếu <id-or-code> <bill|shipping|product> <image-path> [caption]');
    }
    const id = await resolveInvoiceId(siteUrl, cookie, args[0]);
    const uploaded = await uploadAttachments(siteUrl, cookie, id, [
      { kind: args[1], path: args[2], caption: args[3] || '' },
    ]);
    console.log(JSON.stringify({ attachment: uploaded[0] }, null, 2));
    return;
  }

  if (cmd === 'edit-att') {
    if (!args[0] || args[1] === undefined) {
      throw new Error('Thiếu <attId> <caption-text> [bill|shipping|product]');
    }
    const body = { caption: args[1] };
    if (args[2]) body.kind = args[2];
    const res = await api(siteUrl, cookie, `/api/admin/attachments/${args[0]}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    console.log(JSON.stringify({ attachment: res.attachment }, null, 2));
    return;
  }

  if (cmd === 'delete') {
    if (!args[0]) throw new Error('Thiếu <id-or-code>');
    const id = await resolveInvoiceId(siteUrl, cookie, args[0]);
    await api(siteUrl, cookie, `/api/admin/invoices/${id}`, { method: 'DELETE' });
    console.log(JSON.stringify({ deleted: id }));
    return;
  }

  throw new Error(`Lệnh không hợp lệ: ${cmd}`);
}

main().catch((err) => {
  console.error('Lỗi:', err.message);
  process.exit(1);
});
