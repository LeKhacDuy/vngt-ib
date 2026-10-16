# VNGroup Tourist – English site (vngt-ib)

Website tiếng Anh bán tour inbound cho khách nước ngoài. Là site tĩnh, được build từ API tour
(`https://lekhacduy.io.vn`) – cùng nguồn dữ liệu với vngrouptourist.vn.

## Chạy ở máy

```bash
npm install
npm run build      # tạo dist/
npm run check      # kiểm tra link/ảnh hỏng trong dist/
python3 -m http.server 4000 --directory dist
```

Mở http://localhost:4000. Sửa file nguồn xong phải `npm run build` lại mới thấy.

## Cấu trúc

| Đường dẫn | Là gì |
|---|---|
| `*.html` | Các trang nguồn. `tour-details.html` là khuôn cho trang từng tour |
| `assets/js/tour-utils.js` | Hàm dùng chung: dịch điểm đến/nhãn sang tiếng Anh, giá USD, thẻ tour, định dạng nội dung |
| `assets/js/tour-page.js` | Dựng nội dung trang tour – dùng cả lúc build lẫn trên trình duyệt |
| `assets/js/inquiry.js` | Form liên hệ/đặt tour/thiết kế tour: gửi về `/api/inquiry` |
| `assets/js/track.js` | Ghi nguồn khách (utm) và gửi sự kiện GA4 |
| `server/leads.mjs` | Dịch vụ nhận form, lưu yêu cầu, báo cho sales, trang `/admin/` |
| `assets/css/main.css`, `tailwind.config.js` | CSS; build ra `dist/assets/css/site.css` |
| `assets/img/places/` | Ảnh phong cảnh dùng trên các trang |
| `scripts/build.mjs` | Build: lấy tour từ API, nén ảnh, tạo `/tours/<slug>/`, sitemap, CSS |
| `public/` | File chép thẳng ra gốc site (vd. file xác minh Google Search Console) |
| `deploy/` | Cấu hình nginx mẫu và script build định kỳ |

Tỷ giá quy đổi VND → USD nằm ở `VND_PER_USD` trong `assets/js/tour-utils.js`.

## Form và trang quản trị yêu cầu

Form Contact, Booking và Plan Your Trip gửi về dịch vụ `server/leads.mjs` (chạy bằng systemd: `deploy/vngt-ib-leads.service`):

- Yêu cầu được lưu ở `/var/lib/vngt-ib/leads.jsonl` trên server, kèm trang khách gửi và nguồn (utm, trang giới thiệu).
- Xem danh sách / tải CSV: https://vngrouptourist.com/admin/ (đăng nhập `admin`). Đặt mật khẩu trên server: `/code/vngt-ib/deploy/set-admin-password.sh`.
- Thông báo cho sales (tùy chọn, thêm vào `/code/vngt-ib/.env` rồi `systemctl restart vngt-ib-leads`):
  - Email: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `NOTIFY_EMAIL` – gửi cho sales và gửi email xác nhận cho khách.
  - Telegram: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.
- Nếu dịch vụ lỗi, form tự chuyển sang mở ứng dụng email của khách kèm nội dung để không mất yêu cầu.

Chạy thử ở máy (vừa phục vụ site trong `dist/`, vừa nhận form):

```bash
STATIC_DIR=dist PORT=4000 npm run leads
```

## Kiểm tra dữ liệu tour

Mỗi lần build ghi `reports/tour-data-issues.csv` (tiếng Việt, cho Điều hành): tour lệch số ngày, tên có mã nội bộ hoặc sai chính tả, thiếu giá/ảnh/lịch trình, trùng tên. Khi ô "số ngày" mâu thuẫn với cả tên tour và lịch trình, web tạm hiển thị theo lịch trình.

## Biến môi trường khi build

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `SITE_URL` | `https://vngrouptourist.com` | Địa chỉ public, dùng cho canonical, sitemap, ảnh chia sẻ |
| `API_BASE` | `https://lekhacduy.io.vn` | API tour |
| `GA_ID` | (trống) | Mã Google Analytics 4. Trống = không gắn analytics. Sự kiện đã gắn sẵn: `generate_lead`, `form_start`, `contact_click`, `begin_booking`, `plan_trip_click` |
| `WHATSAPP` | (trống) | Số WhatsApp dạng quốc tế, chỉ chữ số (vd. `84931867376`). Có thì hiện nút WhatsApp nổi trên mọi trang |

## Deploy lên VPS

Đang chạy tại https://vngrouptourist.com trên server `103.90.227.39` (code ở `/code/vngt-ib`).
Cron trên server `git pull` nhánh `main` rồi build lại mỗi giờ (phút thứ 7), nên **push lên `main` là lên web trong vòng 1 tiếng**.

Cài mới từ đầu:

1. DNS (quản lý ở iNET): bản ghi A `@` trỏ về IP server, `www` là CNAME về `vngrouptourist.com`. **Giữ nguyên bản ghi MX** (email Google Workspace).
2. Trên VPS:
   ```bash
   git clone https://github.com/LeKhacDuy/vngt-ib.git /code/vngt-ib
   cd /code/vngt-ib
   printf 'SITE_URL=https://vngrouptourist.com\n' > .env
   ./deploy/rebuild.sh
   ```
3. nginx: chép `deploy/nginx.conf.example`, lấy chứng chỉ SSL bằng certbot (lệnh ở đầu file; chứng chỉ tự gia hạn qua `certbot.timer`).
4. Cron build lại mỗi giờ để tour mới/sửa giá tự cập nhật:
   ```
   0 * * * * /code/vngt-ib/deploy/rebuild.sh >> /var/log/vngt-ib-build.log 2>&1
   ```

Tour thêm sau lần build gần nhất vẫn xem được (qua `tour-details.html?id=`, gọi API trực tiếp);
API phải cho phép tên miền của site (biến `CORS_ALLOW_ORIGINS` trong backend – hiện đã có vngrouptourist.com).
