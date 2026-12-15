import { escapeHtml, sanitizeHttpUrl } from './security';
import type { AttachmentMetaRow, InvoiceDetail } from './types';

function formatNumber(n: number, maxDecimals = 2): string {
  return new Intl.NumberFormat('vi-VN', {
    maximumFractionDigits: maxDecimals,
  }).format(n);
}

function formatVnd(n: number): string {
  return `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 }).format(Math.round(n))} ₫`;
}

function formatDateVi(iso: string): string {
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Ho_Chi_Minh',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

const THEME_INIT_SCRIPT = `<script>(function(){try{var t=localStorage.getItem('muaho_theme');if(t==='dark'||(!t&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches)){document.documentElement.setAttribute('data-theme','dark');}}catch(e){}})();</script>`;

export function renderNotFoundPage(): string {
  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow, noarchive" />
  <meta name="referrer" content="no-referrer" />
  <title>Không tìm thấy trang</title>
  ${THEME_INIT_SCRIPT}
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body class="bg-slate">
  <main class="center-box">
    <div class="card empty-card">
      <div class="empty-code">404</div>
      <h1>Liên kết không tồn tại hoặc đã hết hiệu lực</h1>
      <p class="muted">Vui lòng kiểm tra lại đường dẫn hoặc liên hệ người gửi hóa đơn.</p>
    </div>
  </main>
</body>
</html>`;
}

function renderAttachmentGrid(
  items: AttachmentMetaRow[],
  token: string,
  title: string,
  sectionId?: string,
): string {
  if (items.length === 0) return '';
  const cards = items
    .map((att) => {
      const src = `/v/${encodeURIComponent(token)}/img/${encodeURIComponent(att.id)}`;
      const caption = att.caption ? escapeHtml(att.caption) : '';
      return `
        <figure class="photo-card">
          <button type="button" class="photo-trigger" data-lightbox-src="${src}" data-lightbox-caption="${caption}">
            <img src="${src}" alt="${caption || title}" loading="lazy" />
          </button>
          ${caption ? `<figcaption>${caption}</figcaption>` : ''}
        </figure>`;
    })
    .join('');

  return `
    <section ${sectionId ? `id="${sectionId}"` : ''} class="card section-card">
      <h2 class="section-title">${escapeHtml(title)} (${items.length})</h2>
      <div class="photo-grid">${cards}</div>
    </section>`;
}

export function renderCustomerInvoicePage(invoice: InvoiceDetail): string {
  const hasRate =
    invoice.exchange_rate > 0 || invoice.items.some((it) => (it.exchange_rate ?? 0) > 0);
  let totalVnd = 0;
  const totalsByCurrency = new Map<string, number>();

  const itemRowsHtml = invoice.items
    .map((item, idx) => {
      const itemCurrency = item.currency || invoice.currency;
      const itemRate = item.exchange_rate || invoice.exchange_rate;
      const subtotalForeign = item.quantity * item.unit_price_foreign;
      const subtotalVnd = subtotalForeign * itemRate;
      totalVnd += subtotalVnd;
      totalsByCurrency.set(itemCurrency, (totalsByCurrency.get(itemCurrency) ?? 0) + subtotalForeign);

      const safeUrl = sanitizeHttpUrl(item.product_url);
      const urlHtml = safeUrl
        ? `<a class="item-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">Xem sản phẩm ↗</a>`
        : '';
      const noteHtml = item.note ? `<div class="item-note">${escapeHtml(item.note)}</div>` : '';

      const rateCell = hasRate
        ? `<td class="col-rate num" data-label="Tỷ giá">${formatNumber(itemRate, 2)}</td>`
        : '';
      const totalCell = hasRate
        ? `<td class="col-total num" data-label="Thành tiền">
            <div class="vnd-strong">${formatVnd(subtotalVnd)}</div>
            <div class="foreign-sub">${formatNumber(subtotalForeign, 2)} ${escapeHtml(itemCurrency)}</div>
          </td>`
        : `<td class="col-total num" data-label="Thành tiền">
            <div class="vnd-strong">${formatNumber(subtotalForeign, 2)} ${escapeHtml(itemCurrency)}</div>
          </td>`;

      return `
        <tr>
          <td class="col-num" data-label="#"><span class="idx-pill">${idx + 1}</span></td>
          <td class="col-name" data-label="Sản phẩm">
            <div class="item-name">${escapeHtml(item.name)}</div>
            ${noteHtml}
            ${urlHtml}
          </td>
          <td class="col-qty num" data-label="SL">${formatNumber(item.quantity, 2)}</td>
          <td class="col-price num" data-label="Đơn giá">${formatNumber(item.unit_price_foreign, 2)} ${escapeHtml(itemCurrency)}</td>
          ${rateCell}
          ${totalCell}
        </tr>`;
    })
    .join('');

  const rateBadge =
    invoice.exchange_rate > 0
      ? `${escapeHtml(invoice.currency)} · Tỷ giá ${formatNumber(invoice.exchange_rate, 2)}`
      : escapeHtml(invoice.currency);

  const summaryTotalsHtml = hasRate
    ? `${
        totalsByCurrency.size === 1
          ? `<div class="summary-row">
              <span class="muted">Tổng ngoại tệ (${escapeHtml(invoice.currency)})</span>
              <span class="num">${formatNumber(totalsByCurrency.get(invoice.currency) ?? 0, 2)} ${escapeHtml(invoice.currency)}</span>
            </div>`
          : ''
      }
      <div class="summary-row summary-grand">
        <span>Tổng cộng (VNĐ)</span>
        <span class="num">${formatVnd(totalVnd)}</span>
      </div>`
    : Array.from(totalsByCurrency.entries())
        .map(([curr, amt]) =>
          curr === 'VND'
            ? `<div class="summary-row summary-grand">
                <span>Tổng cộng (VNĐ)</span>
                <span class="num">${formatVnd(amt)}</span>
              </div>`
            : `<div class="summary-row">
                <span class="muted">Tổng giá tham khảo (${escapeHtml(curr)})</span>
                <span class="num">${formatNumber(amt, 2)} ${escapeHtml(curr)}</span>
              </div>`,
        )
        .join('');

  const billPhotos = invoice.attachments.filter((a) => a.kind === 'bill');
  const shippingPhotos = invoice.attachments.filter((a) => a.kind === 'shipping');
  const productPhotos = invoice.attachments.filter((a) => a.kind === 'product');

  const ship = invoice.intl_shipping;
  let intlShippingHtml = '';
  if (ship || shippingPhotos.length > 0) {
    const statusMap = {
      pending: { label: 'Chờ hàng về kho / Hải quan', cls: 'badge-warn' },
      billed: { label: 'Chờ thanh toán cước', cls: 'badge-primary' },
      paid: { label: 'Đã thanh toán', cls: 'badge-success' },
    };
    const st = statusMap[ship?.status ?? 'pending'];
    const feeText =
      ship && ship.amount !== null
        ? ship.currency === 'VND'
          ? formatVnd(ship.amount)
          : `${formatNumber(ship.amount, 2)} ${escapeHtml(ship.currency)}`
        : 'Chưa có (chờ hàng đến kho / hải quan)';

    const shippingPhotosHtml =
      shippingPhotos.length > 0
        ? `<div class="photo-grid" style="margin-top:14px;">${shippingPhotos
            .map((att) => {
              const src = `/v/${encodeURIComponent(invoice.token)}/img/${encodeURIComponent(att.id)}`;
              const caption = att.caption ? escapeHtml(att.caption) : '';
              return `<figure class="photo-card">
                <button type="button" class="photo-trigger" data-lightbox-src="${src}" data-lightbox-caption="${caption}">
                  <img src="${src}" alt="${caption || 'Ảnh bill vận chuyển quốc tế'}" loading="lazy" />
                </button>
                ${caption ? `<figcaption>${caption}</figcaption>` : ''}
              </figure>`;
            })
            .join('')}</div>`
        : '';

    intlShippingHtml = `
      <section class="card section-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
          <h2 class="section-title" style="margin:0;">Vận chuyển quốc tế (Thanh toán lần 2)</h2>
          <span class="badge ${st.cls}">${st.label}</span>
        </div>
        <div class="summary-box" style="margin-left:0;max-width:100%;">
          <div class="summary-row">
            <span class="muted">Phí vận chuyển quốc tế</span>
            <span class="num" style="font-weight:700;color:var(--primary);">${feeText}</span>
          </div>
          ${
            ship?.tracking_code
              ? `<div class="summary-row"><span class="muted">Mã vận đơn</span><span style="display:inline-flex;align-items:center;gap:6px;"><span>${escapeHtml(ship.tracking_code)}</span><button type="button" class="btn btn-sm no-print" onclick="navigator.clipboard?.writeText('${escapeHtml(ship.tracking_code)}').then(()=>this.textContent='✓ Đã copy')">Copy</button></span></div>`
              : ''
          }
          ${
            ship?.weight
              ? `<div class="summary-row"><span class="muted">Cân nặng</span><span>${escapeHtml(ship.weight)}</span></div>`
              : ''
          }
          ${
            ship?.note
              ? `<div class="summary-row"><span class="muted">Ghi chú</span><span>${escapeHtml(ship.note)}</span></div>`
              : ''
          }
        </div>
        ${shippingPhotosHtml}
      </section>`;
  }

  let grandDisplay = '';
  if (
    invoice.grand_total_vnd !== null &&
    invoice.grand_total_vnd !== undefined &&
    Number.isFinite(invoice.grand_total_vnd)
  ) {
    grandDisplay = formatVnd(invoice.grand_total_vnd);
  } else if (hasRate) {
    const shipVnd = ship && ship.amount !== null && ship.currency === 'VND' ? ship.amount : 0;
    grandDisplay = formatVnd(totalVnd + shipVnd);
    if (ship && ship.amount !== null && ship.currency !== 'VND') {
      grandDisplay += ` + ${formatNumber(ship.amount, 2)} ${escapeHtml(ship.currency)}`;
    }
  } else {
    const combined = new Map<string, number>(totalsByCurrency);
    if (ship && ship.amount !== null) {
      combined.set(ship.currency, (combined.get(ship.currency) ?? 0) + ship.amount);
    }
    grandDisplay = Array.from(combined.entries())
      .map(([curr, amt]) => (curr === 'VND' ? formatVnd(amt) : `${formatNumber(amt, 2)} ${escapeHtml(curr)}`))
      .join(' + ');
  }

  const hasGrandOverride =
    invoice.grand_total_vnd !== null &&
    invoice.grand_total_vnd !== undefined &&
    Number.isFinite(invoice.grand_total_vnd);

  const grandSub =
    hasGrandOverride && ship && ship.amount !== null && ship.currency === 'VND' && (invoice.grand_total_vnd ?? 0) >= ship.amount
      ? `Tiền hàng theo bill: ${formatVnd((invoice.grand_total_vnd ?? 0) - ship.amount)} + VCQT: ${formatVnd(ship.amount)}`
      : hasGrandOverride && ship && ship.status === 'pending' && ship.amount === null
        ? 'Tiền hàng theo bill VNĐ (chưa gồm phí vận chuyển quốc tế đang chờ về kho)'
        : ship && ship.status === 'pending' && ship.amount === null
          ? 'Tiền hàng (chưa gồm phí vận chuyển quốc tế đang chờ về kho)'
          : ship && ship.amount !== null
            ? 'Bao gồm tiền hàng + phí vận chuyển quốc tế'
            : 'Tổng giá trị đơn hàng';

  const grandBannerHtml = `
    <section id="grand-total" class="card section-card grand-total-banner">
      <div>
        <div class="grand-total-label">TỔNG CỘNG TẤT CẢ</div>
        <div class="grand-total-sub">${escapeHtml(grandSub)}</div>
      </div>
      <div class="grand-total-amount num">${grandDisplay}</div>
    </section>`;

  const kpiStripHtml = `
    <section class="kpi-strip no-print">
      <div class="kpi-item">
        <span class="kpi-label">Sản phẩm</span>
        <span class="kpi-value">${invoice.items.length} món</span>
      </div>
      ${
        invoice.attachments.length > 0
          ? `<a href="#photos" class="kpi-item">
              <span class="kpi-label">Ảnh đính kèm</span>
              <span class="kpi-value">${invoice.attachments.length} ảnh ↗</span>
            </a>`
          : `<div class="kpi-item">
              <span class="kpi-label">Ảnh đính kèm</span>
              <span class="kpi-value">0 ảnh</span>
            </div>`
      }
      <a href="#grand-total" class="kpi-item kpi-item-accent">
        <span class="kpi-label">Tổng thanh toán</span>
        <span class="kpi-value num" style="text-align:left;">${grandDisplay}</span>
      </a>
    </section>`;

  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow, noarchive" />
  <meta name="referrer" content="no-referrer" />
  <title>Hóa đơn mua hàng hộ</title>
  ${THEME_INIT_SCRIPT}
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body class="bg-slate">
  <main class="container receipt-wrap">
    <header class="card receipt-header">
      <div>
        <div class="badge-row">
          <span class="badge badge-primary">${escapeHtml(invoice.code || 'HÓA ĐƠN')}</span>
          <span class="badge">${rateBadge}</span>
        </div>
        <h1 class="receipt-title">Hóa đơn mua hàng hộ</h1>
        <p class="muted">Khách hàng: <strong>${escapeHtml(invoice.customer_label)}</strong></p>
        <p class="muted small">Cập nhật: ${escapeHtml(formatDateVi(invoice.updated_at))}</p>
      </div>
      <div class="no-print" style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-secondary" data-theme-toggle>🌙 Tối</button>
        <button type="button" class="btn btn-secondary" onclick="window.print()">In / Lưu PDF</button>
      </div>
    </header>

    ${kpiStripHtml}

    <section class="card section-card">
      <h2 class="section-title">Danh sách sản phẩm (${invoice.items.length})</h2>
      <div class="table-wrap">
        <table class="receipt-table">
          <thead>
            <tr>
              <th class="col-num">#</th>
              <th>Sản phẩm</th>
              <th class="num">SL</th>
              <th class="num">Đơn giá</th>
              ${hasRate ? '<th class="num">Tỷ giá</th>' : ''}
              <th class="num">Thành tiền</th>
            </tr>
          </thead>
          <tbody>
            ${itemRowsHtml || `<tr><td colspan="${hasRate ? 6 : 5}" class="muted center">Chưa có sản phẩm nào.</td></tr>`}
          </tbody>
        </table>
      </div>

      <div class="summary-box">
        <div class="summary-row">
          <span class="muted">Số lượng mặt hàng</span>
          <span>${invoice.items.length} món</span>
        </div>
        ${summaryTotalsHtml}
      </div>
    </section>

    ${
      invoice.note
        ? `<section class="card section-card">
            <h2 class="section-title">Ghi chú</h2>
            <p class="note-text">${escapeHtml(invoice.note)}</p>
          </section>`
        : ''
    }

    ${intlShippingHtml}
    ${grandBannerHtml}
    ${renderAttachmentGrid(billPhotos, invoice.token, 'Ảnh bill mua hàng (Lần 1)', 'photos')}
    ${renderAttachmentGrid(productPhotos, invoice.token, 'Ảnh hàng thực tế', billPhotos.length === 0 ? 'photos' : undefined)}
  </main>

  <div id="lightbox" class="lightbox hidden" role="dialog" aria-modal="true">
    <button type="button" class="lightbox-close" aria-label="Đóng">✕</button>
    <button type="button" id="lightbox-prev" class="lightbox-nav lightbox-prev" aria-label="Ảnh trước">‹</button>
    <img id="lightbox-img" src="" alt="" />
    <button type="button" id="lightbox-next" class="lightbox-nav lightbox-next" aria-label="Ảnh sau">›</button>
    <p id="lightbox-caption" class="lightbox-caption"></p>
    <div id="lightbox-counter" class="lightbox-counter"></div>
  </div>

  <script src="/assets/theme.js"></script>
  <script>
    (function () {
      const lb = document.getElementById('lightbox');
      const lbImg = document.getElementById('lightbox-img');
      const lbCap = document.getElementById('lightbox-caption');
      const lbCnt = document.getElementById('lightbox-counter');
      const prevBtn = document.getElementById('lightbox-prev');
      const nextBtn = document.getElementById('lightbox-next');
      const triggers = Array.from(document.querySelectorAll('.photo-trigger'));
      let currentIdx = -1;

      function showAt(idx) {
        if (triggers.length === 0) return;
        currentIdx = (idx + triggers.length) % triggers.length;
        const btn = triggers[currentIdx];
        lbImg.src = btn.getAttribute('data-lightbox-src') || '';
        lbCap.textContent = btn.getAttribute('data-lightbox-caption') || '';
        lbCnt.textContent = (currentIdx + 1) + ' / ' + triggers.length;
        prevBtn.style.display = triggers.length > 1 ? 'flex' : 'none';
        nextBtn.style.display = triggers.length > 1 ? 'flex' : 'none';
        lb.classList.remove('hidden');
      }

      function closeLb() {
        lb.classList.add('hidden');
        lbImg.src = '';
        currentIdx = -1;
      }

      triggers.forEach(function (btn, idx) {
        btn.addEventListener('click', function () {
          showAt(idx);
        });
      });

      prevBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        showAt(currentIdx - 1);
      });
      nextBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        showAt(currentIdx + 1);
      });
      lb.addEventListener('click', function (e) {
        if (e.target === lb || e.target.classList.contains('lightbox-close')) closeLb();
      });
      document.addEventListener('keydown', function (e) {
        if (lb.classList.contains('hidden')) return;
        if (e.key === 'Escape') closeLb();
        if (e.key === 'ArrowLeft') showAt(currentIdx - 1);
        if (e.key === 'ArrowRight') showAt(currentIdx + 1);
      });
    })();
  </script>
</body>
</html>`;
}

export function renderAdminPage(): string {
  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow, noarchive" />
  <meta name="referrer" content="no-referrer" />
  <title>Quản lý hóa đơn</title>
  ${THEME_INIT_SCRIPT}
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body class="bg-slate">
  <div id="app" class="container admin-wrap">
    <div class="card center-loading">Đang tải...</div>
  </div>
  <div id="toast" class="toast hidden"></div>
  <script src="/assets/theme.js"></script>
  <script src="/assets/admin.js"></script>
</body>
</html>`;
}
