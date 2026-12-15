(function () {
  const appEl = document.getElementById('app');
  const toastEl = document.getElementById('toast');

  const CURRENCIES = ['JPY', 'USD', 'CNY', 'KRW', 'EUR', 'GBP', 'THB', 'VND'];

  const state = {
    authenticated: false,
    view: 'list', // 'list' | 'form'
    invoices: [],
    search: '',
    editingId: null,
    form: null,
    pendingFiles: [], // queued before initial save
    saving: false,
  };

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
  }

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtVnd(n) {
    return new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 }).format(Math.round(n || 0)) + ' ₫';
  }

  function fmtNum(n) {
    return new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(n || 0);
  }

  function customerUrl(token) {
    return `${window.location.origin}/v/${token}`;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Đã copy link hóa đơn!');
    } catch {
      window.prompt('Copy đường dẫn:', text);
    }
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Lỗi ${res.status}`);
      err.status = res.status;
      err.code = data.code;
      throw err;
    }
    return data;
  }

  function invoiceToForm(inv) {
    const items = (inv.items || []).map((it) => ({
      name: it.name,
      product_url: it.product_url || '',
      quantity: it.quantity,
      unit_price_foreign: it.unit_price_foreign,
      exchange_rate: it.exchange_rate ?? '',
      note: it.note || '',
    }));
    if (items.length === 0) {
      items.push({ name: '', product_url: '', quantity: 1, unit_price_foreign: 0, exchange_rate: '', note: '' });
    }
    return {
      id: inv.id,
      token: inv.token,
      updated_at: inv.updated_at,
      code: inv.code,
      customer_label: inv.customer_label,
      currency: inv.currency,
      exchange_rate: inv.exchange_rate,
      grand_total_vnd: inv.grand_total_vnd ?? '',
      note: inv.note,
      intl_shipping: inv.intl_shipping
        ? {
            status: inv.intl_shipping.status || 'pending',
            amount: inv.intl_shipping.amount ?? '',
            currency: inv.intl_shipping.currency || 'VND',
            tracking_code: inv.intl_shipping.tracking_code || '',
            weight: inv.intl_shipping.weight || '',
            note: inv.intl_shipping.note || '',
          }
        : { status: 'none', amount: '', currency: 'VND', tracking_code: '', weight: '', note: '' },
      is_active: Boolean(inv.is_active),
      items,
      attachments: (inv.attachments || []).map((a) => ({ ...a, _dirty: false })),
    };
  }

  function emptyForm() {
    const d = new Date();
    const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
    return {
      id: null,
      token: null,
      code: `MH-${ymd}-${rand}`,
      customer_label: '',
      currency: 'CNY',
      exchange_rate: 0,
      grand_total_vnd: '',
      note: '',
      intl_shipping: {
        status: 'pending',
        amount: '',
        currency: 'VND',
        tracking_code: '',
        weight: '',
        note: '',
      },
      is_active: true,
      items: [
        { name: '', product_url: '', quantity: 1, unit_price_foreign: 0, exchange_rate: '', note: '' },
      ],
      attachments: [],
    };
  }

  async function compressImage(file) {
    const img = await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        URL.revokeObjectURL(url);
        resolve(image);
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Không đọc được file ảnh'));
      };
      image.src = url;
    });

    const maxDim = 1600;
    let { width, height } = img;
    if (width > maxDim || height > maxDim) {
      if (width >= height) {
        height = Math.round((height * maxDim) / width);
        width = maxDim;
      } else {
        width = Math.round((width * maxDim) / height);
        height = maxDim;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, width, height);

    let mimeType = 'image/webp';
    let dataUrl = canvas.toDataURL(mimeType, 0.82);
    if (!dataUrl.startsWith('data:image/webp')) {
      mimeType = 'image/jpeg';
      dataUrl = canvas.toDataURL(mimeType, 0.82);
    }

    const base64 = dataUrl.split(',')[1];
    return { mime_type: mimeType, data_base64: base64 };
  }

  async function uploadAttachment(invoiceId, file, kind, caption) {
    const compressed = await compressImage(file);
    return api(`/api/admin/invoices/${invoiceId}/attachments`, {
      method: 'POST',
      body: JSON.stringify({
        kind,
        caption,
        mime_type: compressed.mime_type,
        data_base64: compressed.data_base64,
      }),
    });
  }

  async function loadInvoices() {
    const data = await api('/api/admin/invoices');
    state.invoices = data.invoices || [];
  }

  function renderLogin() {
    appEl.innerHTML = `
      <div class="card login-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
          <h1 style="margin:0;font-size:1.3rem;">Đăng nhập quản lý hóa đơn</h1>
          <button type="button" class="btn btn-sm" data-theme-toggle>🌙 Tối</button>
        </div>
        <p class="muted small" style="margin:0 0 16px;">Trang nội bộ chỉ dành cho người bán.</p>
        <form id="login-form">
          <div class="field" style="margin-bottom:12px;">
            <label for="pw">Mật khẩu quản trị</label>
            <input id="pw" type="password" class="input" required autofocus placeholder="Nhập ADMIN_PASSWORD" />
          </div>
          <div id="login-err" class="muted small" style="color:var(--danger);margin-bottom:10px;"></div>
          <button type="submit" class="btn btn-primary" style="width:100%;">Đăng nhập</button>
        </form>
      </div>
    `;
    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pw = document.getElementById('pw').value;
      const errEl = document.getElementById('login-err');
      errEl.textContent = '';
      try {
        await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: pw }) });
        state.authenticated = true;
        await loadInvoices();
        render();
      } catch (err) {
        errEl.textContent = err.message;
      }
    });
  }

  function renderList() {
    const q = state.search.trim().toLowerCase();
    const filtered = state.invoices.filter((inv) => {
      if (!q) return true;
      return (
        (inv.code || '').toLowerCase().includes(q) ||
        (inv.customer_label || '').toLowerCase().includes(q)
      );
    });

    const activeCount = state.invoices.filter((i) => i.is_active).length;
    const totalPhotos = state.invoices.reduce((sum, i) => sum + (i.attachment_count || 0), 0);

    const rowsHtml = filtered
      .map((inv) => {
        const activeBadge = inv.is_active
          ? '<span class="badge badge-success">Đang mở</span>'
          : '<span class="badge badge-warn">Đã tạm khóa</span>';
        const shipBadge = inv.intl_shipping
          ? `<span class="badge">${inv.intl_shipping.status === 'paid' ? 'VCQT: Đã TT' : inv.intl_shipping.status === 'billed' ? 'VCQT: Chờ TT' : 'VCQT: Chờ về kho'}</span>`
          : '';
        const hasGrand = inv.grand_total_vnd !== null && inv.grand_total_vnd !== undefined;
        const displayTotal = hasGrand
          ? `<span class="num" style="color:var(--danger);font-weight:700;">${fmtVnd(inv.grand_total_vnd)}</span>`
          : `<span class="num">${inv.exchange_rate > 0 ? fmtVnd(inv.total_vnd) : `${fmtNum(inv.total_foreign)} ${esc(inv.currency)}`}</span>`;
        return `
          <div class="invoice-row">
            <div>
              <div class="badge-row" style="margin-bottom:4px;">
                <span class="badge badge-primary">${esc(inv.code || 'HÓA ĐƠN')}</span>
                ${activeBadge}
                ${shipBadge}
                <span class="badge">${inv.item_count} món · ${inv.attachment_count} ảnh</span>
              </div>
              <div><strong>${esc(inv.customer_label)}</strong> — ${displayTotal}</div>
              <div class="muted small">${esc(inv.currency)} ${inv.exchange_rate > 0 ? `(tỷ giá ${inv.exchange_rate})` : '(ghi nguyên giá gốc)'}</div>
            </div>
            <div class="invoice-row-actions">
              <button type="button" class="btn btn-sm btn-primary" data-copy="${esc(inv.token)}">Copy link</button>
              <a class="btn btn-sm" href="/v/${esc(inv.token)}" target="_blank" rel="noopener noreferrer">Mở</a>
              <button type="button" class="btn btn-sm" data-edit="${esc(inv.id)}">Sửa</button>
              <button type="button" class="btn btn-sm btn-danger" data-del="${esc(inv.id)}">Xóa</button>
            </div>
          </div>
        `;
      })
      .join('');

    appEl.innerHTML = `
      <div class="admin-topbar">
        <h1>Quản lý hóa đơn mua hàng hộ</h1>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn" data-theme-toggle>🌙 Tối</button>
          <button type="button" id="btn-new" class="btn btn-primary">+ Tạo hóa đơn mới</button>
          <button type="button" id="btn-logout" class="btn">Đăng xuất</button>
        </div>
      </div>

      <div class="admin-kpi-grid">
        <div class="kpi-item">
          <span class="kpi-label">Tổng hóa đơn</span>
          <span class="kpi-value">${state.invoices.length}</span>
        </div>
        <div class="kpi-item">
          <span class="kpi-label">Link đang mở</span>
          <span class="kpi-value" style="color:var(--success);">${activeCount}</span>
        </div>
        <div class="kpi-item">
          <span class="kpi-label">Tổng ảnh đính kèm</span>
          <span class="kpi-value">${totalPhotos}</span>
        </div>
      </div>

      <div class="card">
        <div class="toolbar">
          <input id="search-box" class="input" placeholder="Tìm theo mã đơn hoặc tên khách..." value="${esc(state.search)}" />
        </div>
        <div class="invoice-list">
          ${rowsHtml || '<p class="muted center" style="padding:24px 0;">Chưa có hóa đơn nào.</p>'}
        </div>
      </div>
    `;

    document.getElementById('btn-new').addEventListener('click', () => {
      state.editingId = null;
      state.form = emptyForm();
      state.pendingFiles = [];
      state.view = 'form';
      render();
    });

    document.getElementById('btn-logout').addEventListener('click', async () => {
      await api('/api/admin/logout', { method: 'POST' });
      state.authenticated = false;
      render();
    });

    document.getElementById('search-box').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderList();
      const box = document.getElementById('search-box');
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });

    appEl.querySelectorAll('[data-copy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        copyText(customerUrl(btn.getAttribute('data-copy')));
        const orig = btn.textContent;
        btn.textContent = '✓ Đã copy';
        setTimeout(() => {
          btn.textContent = orig;
        }, 1500);
      });
    });

    appEl.querySelectorAll('[data-edit]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-edit');
        const data = await api(`/api/admin/invoices/${id}`);
        const inv = data.invoice;
        state.editingId = inv.id;
        state.pendingFiles = [];
        state.form = invoiceToForm(inv);
        state.view = 'form';
        render();
      });
    });

    appEl.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('Xóa vĩnh viễn hóa đơn này và toàn bộ ảnh đính kèm?')) return;
        const id = btn.getAttribute('data-del');
        await api(`/api/admin/invoices/${id}`, { method: 'DELETE' });
        showToast('Đã xóa hóa đơn');
        await loadInvoices();
        render();
      });
    });
  }

  function computeFormTotal() {
    const f = state.form;
    const baseRate = Number(f.exchange_rate) || 0;
    if (baseRate <= 0) {
      const sumForeign = f.items.reduce((sum, it) => sum + (Number(it.quantity) || 0) * (Number(it.unit_price_foreign) || 0), 0);
      return `${fmtNum(sumForeign)} ${f.currency}`;
    }
    const vnd = f.items.reduce((sum, it) => {
      const qty = Number(it.quantity) || 0;
      const price = Number(it.unit_price_foreign) || 0;
      const rate = it.exchange_rate !== '' && Number(it.exchange_rate) > 0 ? Number(it.exchange_rate) : baseRate;
      return sum + qty * price * rate;
    }, 0);
    return fmtVnd(vnd);
  }

  function renderForm() {
    const f = state.form;
    if (!f.intl_shipping) {
      f.intl_shipping = { status: 'none', amount: '', currency: 'VND', tracking_code: '', weight: '', note: '' };
    }
    const currencyOpts = CURRENCIES.map(
      (c) => `<option value="${c}" ${f.currency === c ? 'selected' : ''}>${c}</option>`,
    ).join('');

    const itemRowsHtml = f.items
      .map((it, idx) => {
        const qty = Number(it.quantity) || 0;
        const price = Number(it.unit_price_foreign) || 0;
        const baseRate = Number(f.exchange_rate) || 0;
        const rate = it.exchange_rate !== '' && Number(it.exchange_rate) > 0 ? Number(it.exchange_rate) : baseRate;
        const rowTotal = rate > 0 ? fmtVnd(qty * price * rate) : `${fmtNum(qty * price)} ${esc(f.currency)}`;
        return `
      <div class="item-card" data-idx="${idx}">
        <div class="item-card-head">
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="idx-pill">${idx + 1}</span>
            <span class="badge" data-row-total="${idx}">${rowTotal}</span>
          </div>
          <button type="button" class="btn btn-sm btn-danger" data-rm-item="${idx}" title="Xóa dòng">✕ Xóa</button>
        </div>
        <div class="item-card-grid-top">
          <div>
            <label class="micro-label">Tên sản phẩm *</label>
            <input class="input" data-field="name" placeholder="VD: Module camera nội soi..." value="${esc(it.name)}" />
          </div>
          <div>
            <label class="micro-label">Link sản phẩm</label>
            <input class="input" data-field="product_url" placeholder="https://item.taobao.com/..." value="${esc(it.product_url)}" />
          </div>
        </div>
        <div class="item-card-grid-bot">
          <div>
            <label class="micro-label">Số lượng</label>
            <input class="input num" data-field="quantity" type="number" step="any" min="0" value="${esc(it.quantity)}" />
          </div>
          <div>
            <label class="micro-label">Đơn giá (${esc(f.currency)})</label>
            <input class="input num" data-field="unit_price_foreign" type="number" step="any" min="0" value="${esc(it.unit_price_foreign)}" />
          </div>
          <div>
            <label class="micro-label">Tỷ giá riêng</label>
            <input class="input num" data-field="exchange_rate" type="number" step="any" min="0" placeholder="Mặc định" value="${esc(it.exchange_rate)}" />
          </div>
          <div>
            <label class="micro-label">Ghi chú / Phân loại</label>
            <input class="input" data-field="note" placeholder="VD: Màu đen, 1 mét..." value="${esc(it.note)}" />
          </div>
        </div>
      </div>`;
      })
      .join('');

    const linkBarHtml = f.token
      ? `
      <div class="link-bar">
        <code>${esc(customerUrl(f.token))}</code>
        <button type="button" id="btn-copy-link" class="btn btn-sm btn-primary">Copy link</button>
        <a class="btn btn-sm" href="/v/${esc(f.token)}" target="_blank" rel="noopener noreferrer">Mở thử</a>
        <button type="button" id="btn-toggle-active" class="btn btn-sm">${f.is_active ? 'Tạm khóa link' : 'Mở lại link'}</button>
        <button type="button" id="btn-rotate-token" class="btn btn-sm btn-danger">Đổi link mới</button>
      </div>`
      : '';

    const savedAttHtml = (f.attachments || [])
      .map(
        (att) => `
      <div class="admin-att-card">
        <a href="/api/admin/attachments/${esc(att.id)}" target="_blank" rel="noopener noreferrer">
          <img src="/api/admin/attachments/${esc(att.id)}" alt="${esc(att.caption)}" loading="lazy" />
        </a>
        <div class="admin-att-body">
          <select class="select" data-att-kind="${esc(att.id)}">
            <option value="bill" ${att.kind === 'bill' ? 'selected' : ''}>Ảnh bill</option>
            <option value="shipping" ${att.kind === 'shipping' ? 'selected' : ''}>Ảnh VCQT</option>
            <option value="product" ${att.kind === 'product' ? 'selected' : ''}>Ảnh hàng</option>
          </select>
          <input class="input" data-att-caption="${esc(att.id)}" placeholder="Chú thích ảnh..." value="${esc(att.caption)}" />
          <div class="admin-att-actions">
            <button type="button" class="btn btn-sm btn-primary" data-save-att="${esc(att.id)}">Lưu ảnh</button>
            <span class="dirty-dot ${att._dirty ? '' : 'hidden'}" data-dirty-badge="${esc(att.id)}">Chưa lưu</span>
            <button type="button" class="btn btn-sm btn-danger" data-del-att="${esc(att.id)}">Xóa</button>
          </div>
        </div>
      </div>`,
      )
      .join('');

    const pendingAttHtml = state.pendingFiles
      .map(
        (p, idx) => `
      <div class="admin-att-card">
        <div style="padding:18px 10px;text-align:center;font-size:0.82rem;background:#f1f5f9;">
          Chờ tải lên: ${esc(p.file.name)} (${p.kind === 'bill' ? 'Bill' : 'Hàng'})
        </div>
        <div class="admin-att-meta">
          <span>${esc(p.caption || 'Không ghi chú')}</span>
          <button type="button" class="btn btn-sm btn-danger" data-rm-pending="${idx}">Bỏ</button>
        </div>
      </div>`,
      )
      .join('');

    appEl.innerHTML = `
      <div class="admin-topbar">
        <h1>${f.id ? 'Chỉnh sửa hóa đơn' : 'Tạo hóa đơn mới'}</h1>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn" data-theme-toggle>🌙 Tối</button>
          <button type="button" id="btn-back" class="btn">← Quay lại danh sách</button>
        </div>
      </div>

      ${linkBarHtml}

      <form id="invoice-form" class="card">
        <div class="form-grid">
          <div class="field">
            <label>Mã đơn</label>
            <input id="f-code" class="input" value="${esc(f.code)}" />
          </div>
          <div class="field">
            <label>Tên / Mã khách hàng * <span class="muted small">(nên viết tắt)</span></label>
            <input id="f-customer" class="input" required placeholder="VD: Anh Minh - Q7" value="${esc(f.customer_label)}" />
          </div>
          <div class="field">
            <label>Tiền tệ mặc định</label>
            <select id="f-currency" class="select">${currencyOpts}</select>
          </div>
          <div class="field">
            <label>Tỷ giá mặc định (VNĐ — để 0 nếu ghi nguyên giá gốc)</label>
            <input id="f-rate" type="number" step="any" min="0" class="input num" value="${esc(f.exchange_rate)}" />
          </div>
        </div>

        <div class="field" style="margin-top:12px;">
          <label>Tổng tất cả thực tế (VNĐ — hiện to đỏ, để trống sẽ tự cộng)</label>
          <input id="f-grand-total" type="number" step="any" min="0" class="input num" placeholder="VD: 2360944" value="${esc(f.grand_total_vnd)}" />
        </div>

        <div class="field" style="margin-top:12px;">
          <label>Ghi chú chung</label>
          <textarea id="f-note" class="textarea" rows="2" placeholder="VD: Đã cọc 500k, dự kiến 7-10 ngày về...">${esc(f.note)}</textarea>
        </div>

        <hr style="border:0;border-top:1px solid var(--border);margin:18px 0;" />

        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h2 class="section-title" style="margin:0;">Danh sách sản phẩm</h2>
          <button type="button" id="btn-add-item" class="btn btn-sm">+ Thêm món</button>
        </div>
        <div id="items-container">${itemRowsHtml}</div>

        <div class="sticky-save-bar">
          <div style="font-size:1.05rem;">
            Tổng tạm tính: <strong id="live-total" style="color:var(--primary);">${computeFormTotal()}</strong>
          </div>
          <button type="submit" id="btn-save" class="btn btn-primary" ${state.saving ? 'disabled' : ''}>
            ${state.saving ? 'Đang lưu...' : '💾 Lưu hóa đơn'}
          </button>
        </div>

        <hr style="border:0;border-top:1px solid var(--border);margin:18px 0;" />
        <h2 class="section-title">Vận chuyển quốc tế (Thanh toán lần 2)</h2>
        <div class="form-grid">
          <div class="field">
            <label>Trạng thái VCQT</label>
            <select id="s-status" class="select">
              <option value="none" ${f.intl_shipping.status === 'none' ? 'selected' : ''}>Không hiển thị mục này</option>
              <option value="pending" ${f.intl_shipping.status === 'pending' ? 'selected' : ''}>Chờ hàng về kho / Hải quan</option>
              <option value="billed" ${f.intl_shipping.status === 'billed' ? 'selected' : ''}>Chờ thanh toán cước</option>
              <option value="paid" ${f.intl_shipping.status === 'paid' ? 'selected' : ''}>Đã thanh toán</option>
            </select>
          </div>
          <div class="field">
            <label>Phí VCQT (để trống nếu chưa có)</label>
            <input id="s-amount" type="number" step="any" min="0" class="input num" placeholder="VD: 85000" value="${esc(f.intl_shipping.amount)}" />
          </div>
          <div class="field">
            <label>Tiền tệ VCQT</label>
            <select id="s-currency" class="select">
              ${['VND', 'CNY', 'JPY', 'USD', 'KRW'].map((c) => `<option value="${c}" ${f.intl_shipping.currency === c ? 'selected' : ''}>${c}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Mã vận đơn / Cân nặng</label>
            <div style="display:flex;gap:6px;">
              <input id="s-tracking" class="input" placeholder="Mã vận đơn" value="${esc(f.intl_shipping.tracking_code)}" />
              <input id="s-weight" class="input" style="max-width:110px;" placeholder="VD: 1.2 kg" value="${esc(f.intl_shipping.weight)}" />
            </div>
          </div>
        </div>
        <div class="field" style="margin-top:10px;">
          <label>Ghi chú VCQT</label>
          <input id="s-note" class="input" placeholder="VD: Thanh toán khi hàng đến hải quan..." value="${esc(f.intl_shipping.note)}" />
        </div>
      </form>

      <section class="card section-card">
        <h2 class="section-title">Ảnh bill mua hàng & ảnh hàng thực tế</h2>
        <div class="form-grid" style="margin-bottom:10px;">
          <div class="field">
            <label>Loại ảnh</label>
            <select id="att-kind" class="select">
              <option value="bill">Ảnh bill mua hàng</option>
              <option value="shipping">Ảnh bill vận chuyển quốc tế</option>
              <option value="product">Ảnh hàng thực tế</option>
            </select>
          </div>
          <div class="field">
            <label>Chú thích ảnh (tùy chọn)</label>
            <input id="att-caption" class="input" placeholder="VD: Bill Mercari ngày 15/12" />
          </div>
        </div>

        <div id="dropzone" class="dropzone">
          <p style="margin:0 0 6px;"><strong>Kéo thả ảnh vào đây</strong>, bấm để chọn file, hoặc <strong>Ctrl+V</strong> để dán ảnh chụp màn hình</p>
          <p class="muted small" style="margin:0;">Ảnh sẽ tự động nén nhẹ trước khi lưu.</p>
          <input id="att-file" type="file" accept="image/jpeg,image/png,image/webp" multiple class="hidden" />
        </div>

        <div class="admin-att-grid">
          ${savedAttHtml}
          ${pendingAttHtml}
        </div>
      </section>
    `;

    document.getElementById('btn-back').addEventListener('click', async () => {
      state.view = 'list';
      await loadInvoices();
      render();
    });

    if (f.token) {
      document.getElementById('btn-copy-link').addEventListener('click', () => copyText(customerUrl(f.token)));
      document.getElementById('btn-toggle-active').addEventListener('click', async () => {
        const nextActive = !f.is_active;
        await api(`/api/admin/invoices/${f.id}/toggle-active`, {
          method: 'POST',
          body: JSON.stringify({ is_active: nextActive }),
        });
        f.is_active = nextActive;
        showToast(nextActive ? 'Đã mở lại link' : 'Đã tạm khóa link');
        render();
      });
      document.getElementById('btn-rotate-token').addEventListener('click', async () => {
        if (!window.confirm('Đổi link mới sẽ làm link cũ mất hiệu lực ngay lập tức. Tiếp tục?')) return;
        const res = await api(`/api/admin/invoices/${f.id}/rotate-token`, { method: 'POST' });
        f.token = res.token;
        showToast('Đã tạo link bí mật mới');
        render();
      });
    }

    document.getElementById('f-code').addEventListener('input', (e) => (f.code = e.target.value));
    document.getElementById('f-customer').addEventListener('input', (e) => (f.customer_label = e.target.value));
    document.getElementById('f-currency').addEventListener('change', (e) => (f.currency = e.target.value));
    document.getElementById('f-rate').addEventListener('input', (e) => {
      f.exchange_rate = e.target.value;
      document.getElementById('live-total').textContent = computeFormTotal();
    });
    document.getElementById('f-grand-total').addEventListener('input', (e) => (f.grand_total_vnd = e.target.value));
    document.getElementById('f-note').addEventListener('input', (e) => (f.note = e.target.value));
    document.getElementById('s-status').addEventListener('change', (e) => (f.intl_shipping.status = e.target.value));
    document.getElementById('s-amount').addEventListener('input', (e) => (f.intl_shipping.amount = e.target.value));
    document.getElementById('s-currency').addEventListener('change', (e) => (f.intl_shipping.currency = e.target.value));
    document.getElementById('s-tracking').addEventListener('input', (e) => (f.intl_shipping.tracking_code = e.target.value));
    document.getElementById('s-weight').addEventListener('input', (e) => (f.intl_shipping.weight = e.target.value));
    document.getElementById('s-note').addEventListener('input', (e) => (f.intl_shipping.note = e.target.value));

    document.getElementById('btn-add-item').addEventListener('click', () => {
      f.items.push({ name: '', product_url: '', quantity: 1, unit_price_foreign: 0, exchange_rate: '', note: '' });
      render();
    });

    appEl.querySelectorAll('.item-card').forEach((row) => {
      const idx = Number(row.getAttribute('data-idx'));
      row.querySelectorAll('[data-field]').forEach((inp) => {
        inp.addEventListener('input', (e) => {
          f.items[idx][inp.getAttribute('data-field')] = e.target.value;
          const it = f.items[idx];
          const qty = Number(it.quantity) || 0;
          const price = Number(it.unit_price_foreign) || 0;
          const baseRate = Number(f.exchange_rate) || 0;
          const rate = it.exchange_rate !== '' && Number(it.exchange_rate) > 0 ? Number(it.exchange_rate) : baseRate;
          const rowBadge = row.querySelector(`[data-row-total="${idx}"]`);
          if (rowBadge) {
            rowBadge.textContent = rate > 0 ? fmtVnd(qty * price * rate) : `${fmtNum(qty * price)} ${f.currency}`;
          }
          document.getElementById('live-total').textContent = computeFormTotal();
        });
      });
    });

    appEl.querySelectorAll('[data-rm-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-rm-item'));
        f.items.splice(idx, 1);
        if (f.items.length === 0) {
          f.items.push({ name: '', product_url: '', quantity: 1, unit_price_foreign: 0, exchange_rate: '', note: '' });
        }
        render();
      });
    });

    appEl.querySelectorAll('[data-save-att]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const attId = btn.getAttribute('data-save-att');
        const kindEl = appEl.querySelector(`[data-att-kind="${attId}"]`);
        const capEl = appEl.querySelector(`[data-att-caption="${attId}"]`);
        btn.disabled = true;
        try {
          const res = await api(`/api/admin/attachments/${attId}`, {
            method: 'PATCH',
            body: JSON.stringify({
              kind: kindEl ? kindEl.value : undefined,
              caption: capEl ? capEl.value : '',
            }),
          });
          const idx = f.attachments.findIndex((a) => a.id === attId);
          if (idx !== -1) f.attachments[idx] = { ...res.attachment, _dirty: false };
          const dirtyEl = appEl.querySelector(`[data-dirty-badge="${attId}"]`);
          if (dirtyEl) dirtyEl.classList.add('hidden');
          showToast('Đã lưu chú thích ảnh');
        } catch (err) {
          showToast(err.message);
        } finally {
          btn.disabled = false;
        }
      });
    });

    appEl.querySelectorAll('[data-att-kind]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const attId = sel.getAttribute('data-att-kind');
        const idx = f.attachments.findIndex((a) => a.id === attId);
        if (idx !== -1) {
          f.attachments[idx].kind = sel.value;
          f.attachments[idx]._dirty = true;
          const dirtyEl = appEl.querySelector(`[data-dirty-badge="${attId}"]`);
          if (dirtyEl) dirtyEl.classList.remove('hidden');
        }
      });
    });

    appEl.querySelectorAll('[data-att-caption]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const attId = inp.getAttribute('data-att-caption');
        const idx = f.attachments.findIndex((a) => a.id === attId);
        if (idx !== -1) {
          f.attachments[idx].caption = inp.value;
          f.attachments[idx]._dirty = true;
          const dirtyEl = appEl.querySelector(`[data-dirty-badge="${attId}"]`);
          if (dirtyEl) dirtyEl.classList.remove('hidden');
        }
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const attId = inp.getAttribute('data-att-caption');
          const btn = appEl.querySelector(`[data-save-att="${attId}"]`);
          if (btn) btn.click();
        }
      });
    });

    appEl.querySelectorAll('[data-del-att]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const attId = btn.getAttribute('data-del-att');
        await api(`/api/admin/attachments/${attId}`, { method: 'DELETE' });
        f.attachments = f.attachments.filter((a) => a.id !== attId);
        showToast('Đã xóa ảnh');
        render();
      });
    });

    appEl.querySelectorAll('[data-rm-pending]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-rm-pending'));
        state.pendingFiles.splice(idx, 1);
        render();
      });
    });

    async function handleFiles(fileList) {
      const kind = document.getElementById('att-kind').value;
      const caption = document.getElementById('att-caption').value.trim();
      const files = Array.from(fileList).filter((file) => file.type.startsWith('image/'));
      if (files.length === 0) return;

      if (!f.id) {
        for (const file of files) {
          state.pendingFiles.push({ file, kind, caption });
        }
        showToast(`Đã thêm ${files.length} ảnh (sẽ tải lên khi bấm Lưu)`);
        render();
        return;
      }

      for (const file of files) {
        try {
          const res = await uploadAttachment(f.id, file, kind, caption);
          f.attachments.push(res.attachment);
        } catch (err) {
          showToast(err.message);
        }
      }
      document.getElementById('att-caption').value = '';
      showToast('Đã tải ảnh lên');
      render();
    }

    const dz = document.getElementById('dropzone');
    const fileInput = document.getElementById('att-file');
    dz.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => handleFiles(e.target.files));
    dz.addEventListener('dragover', (e) => {
      e.preventDefault();
      dz.classList.add('dragover');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      handleFiles(e.dataTransfer.files);
    });

    document.getElementById('invoice-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const validItems = f.items.filter((it) => String(it.name || '').trim().length > 0);
      if (validItems.length === 0) {
        showToast('Vui lòng nhập ít nhất 1 sản phẩm');
        return;
      }

      state.saving = true;
      render();

      try {
        const payload = {
          code: f.code,
          customer_label: f.customer_label,
          currency: f.currency,
          exchange_rate: Number(f.exchange_rate) >= 0 ? Number(f.exchange_rate) : 0,
          grand_total_vnd: f.grand_total_vnd !== '' ? Number(f.grand_total_vnd) : null,
          note: f.note,
          intl_shipping:
            f.intl_shipping.status === 'none'
              ? null
              : {
                  status: f.intl_shipping.status,
                  amount: f.intl_shipping.amount !== '' ? Number(f.intl_shipping.amount) : null,
                  currency: f.intl_shipping.currency,
                  tracking_code: f.intl_shipping.tracking_code,
                  weight: f.intl_shipping.weight,
                  note: f.intl_shipping.note,
                },
          is_active: f.is_active,
          expected_updated_at: f.updated_at || undefined,
          items: validItems.map((it) => ({
            name: it.name,
            product_url: it.product_url,
            quantity: Number(it.quantity) || 1,
            unit_price_foreign: Number(it.unit_price_foreign) || 0,
            exchange_rate: it.exchange_rate !== '' ? Number(it.exchange_rate) : null,
            note: it.note,
          })),
        };

        let saved;
        if (f.id) {
          const res = await api(`/api/admin/invoices/${f.id}`, { method: 'PUT', body: JSON.stringify(payload) });
          saved = res.invoice;
        } else {
          const res = await api('/api/admin/invoices', { method: 'POST', body: JSON.stringify(payload) });
          saved = res.invoice;
        }

        if (f.id) {
          for (const att of f.attachments || []) {
            if (att._dirty) {
              const attRes = await api(`/api/admin/attachments/${att.id}`, {
                method: 'PATCH',
                body: JSON.stringify({ kind: att.kind, caption: att.caption || '' }),
              });
              const idx = saved.attachments.findIndex((a) => a.id === att.id);
              if (idx !== -1) saved.attachments[idx] = attRes.attachment;
            }
          }
        }

        if (state.pendingFiles.length > 0) {
          for (const p of state.pendingFiles) {
            const attRes = await uploadAttachment(saved.id, p.file, p.kind, p.caption);
            saved.attachments.push(attRes.attachment);
          }
          state.pendingFiles = [];
        }

        state.editingId = saved.id;
        state.form = invoiceToForm(saved);
        showToast('Đã lưu hóa đơn!');
      } catch (err) {
        if (err.status === 409 && f.id) {
          try {
            const latest = await api(`/api/admin/invoices/${f.id}`);
            state.form = invoiceToForm(latest.invoice);
            showToast('Hóa đơn đã có cập nhật mới — đã tự tải lại bản mới nhất (chưa ghi đè)!');
          } catch {
            showToast(err.message);
          }
        } else {
          showToast(err.message);
        }
      } finally {
        state.saving = false;
        render();
      }
    });
  }

  document.addEventListener('paste', (e) => {
    if (state.view !== 'form' || !state.authenticated) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    const files = [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      const dt = new DataTransfer();
      files.forEach((f) => dt.items.add(f));
      const fileInput = document.getElementById('att-file');
      if (fileInput) {
        fileInput.files = dt.files;
        fileInput.dispatchEvent(new Event('change'));
      }
    }
  });

  function render() {
    if (!state.authenticated) {
      renderLogin();
    } else if (state.view === 'form') {
      renderForm();
    } else {
      renderList();
    }
    if (window.syncThemeButtons) window.syncThemeButtons();
  }

  (async function init() {
    try {
      const me = await api('/api/admin/me');
      state.authenticated = Boolean(me.authenticated);
      if (state.authenticated) {
        await loadInvoices();
      }
    } catch {
      state.authenticated = false;
    }
    render();
  })();
})();
