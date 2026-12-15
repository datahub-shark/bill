# Hóa đơn mua hàng hộ riêng tư (`*.pages.dev`)

Ứng dụng web quản lý và chia sẻ hóa đơn mua hàng hộ chạy trên **Cloudflare Pages + Pages Functions + Cloudflare D1** (miễn phí 100%, không cần thẻ tín dụng).

- **Trang chủ (`/`)** và các link sai trả về **404 trung lập**, không lộ danh sách hóa đơn hay đường dẫn `/admin`.
- **Link khách hàng (`/v/<token>`)** dùng chuỗi ngẫu nhiên 32 ký tự (192-bit), có thể tạm khóa hoặc đổi link mới bất cứ lúc nào.
- **Ảnh bill & ảnh hàng thực tế** được nén tự động trên trình duyệt và lưu riêng tư trong D1, chỉ xem được khi có đúng token đang mở.
- Chặn bot tìm kiếm (`robots.txt`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`).

---

## 1. Chạy thử trên máy (Local)

```bash
npm install
copy .dev.vars.example .dev.vars   # sửa ADMIN_PASSWORD theo ý bạn
npm run db:migrate:local
npm run dev
```

Mở trình duyệt vào `http://localhost:8788/admin` để đăng nhập và tạo hóa đơn.

---

## 2. Đưa lên `*.pages.dev` (Miễn phí)

### Bước 1: Tạo database D1 trên Cloudflare
Đăng nhập Cloudflare CLI và tạo DB:

```bash
npx wrangler login
npx wrangler d1 create muaho-invoices-db
```

Copy `database_id` vừa tạo dán vào file `wrangler.jsonc` (thay cho `REPLACE_WITH_YOUR_D1_DATABASE_ID`), rồi chạy migration lên D1 thật:

```bash
npm run db:migrate:remote
```

### Bước 2: Deploy lên Cloudflare Pages
**Cách A — Deploy trực tiếp từ máy:**
```bash
npm run deploy
```

**Cách B — Nối với GitHub Repo Private (tự động deploy mỗi lần push):**
1. Đẩy thư mục `muaho-bill` lên một repo GitHub **Private**.
2. Vào **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**.
3. Chọn repo vừa tạo, đặt **Build output directory** là `public` (không cần Build command).

### Bước 3: Gắn Database & Mật khẩu Admin trên Cloudflare Dashboard
1. Vào project Pages vừa tạo → **Settings → Functions → D1 database bindings** → thêm binding tên `DB` trỏ tới `muaho-invoices-db` (cho cả Production và Preview).
2. Vào **Settings → Environment variables** → thêm biến **Encrypted** tên `ADMIN_PASSWORD` (mật khẩu đăng nhập trang `/admin`) và `SESSION_SECRET` (chuỗi ngẫu nhiên bất kỳ).
3. Deploy lại 1 lần để nhận biến môi trường mới, sau đó truy cập `https://<ten-du-an>.pages.dev/admin`.

---

## 3. Cập nhật nhanh bằng trợ lý AI (gửi ảnh bill trong chat)

1. Mở file `.env.remote` (đã được gitignore) và điền `ADMIN_PASSWORD` của bạn.
2. Khi cần tạo/sửa hóa đơn, chỉ cần gửi ảnh giao dịch + tên khách hàng cho trợ lý AI; trợ lý sẽ dùng `scripts/invoice-cli.mjs` (`list`, `get`, `create`, `update`, `attach`, `delete`) để đẩy dữ liệu và ảnh lên thẳng web.

