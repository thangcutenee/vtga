# OVERNIGHT AUDIT & SECURITY HARDENING REPORT

- **Dự án:** AoV Poster Studio v2 (`G:\Other computers\My Laptop\AoV-Poster-Studio-v2`)
- **Thời gian hoàn tất:** 2026-12-11
- **Chế độ:** Unattended Overnight Execution (Phase 0 → Phase 4)

---

## 1. Phase 0 — Safety Snapshot (Điểm khôi phục)

- **Trạng thái Git:** Thư mục dự án **không phải Git repository** (`.git` không tồn tại), do đó không tự ý khởi tạo Git repo trên ổ Google Drive (`G:\`) để tránh đồng bộ hàng trăm MB thư mục `data/`.
- **Điểm khôi phục thay thế (Pre-Audit Code Snapshot):** Đã sao lưu toàn bộ mã nguồn sạch trước khi chỉnh sửa (`src/`, `frontend/src/`, `server.js`, `package.json`, `.env.example`) vào:
  - `C:\Users\Tiadals\.gemini\antigravity\brain\4cbaf8da-a67a-464c-bce8-9ed13f01b5e9\scratch\pre_audit_backup\`
- **An toàn Database:** Không có bất kỳ thao tác `DROP`, `TRUNCATE`, `ALTER`, hay xóa dữ liệu nào lên DB thật (`data/studio.db`). Toàn bộ test mới chạy trên `DATA_DIR` tạm độc lập trong `os.tmpdir()`. Không cần file `proposed_db_migration.sql` vì schema hiện tại đã chuẩn hóa tốt.

---

## 2. Phase 1 — Tech Stack & Clean Code / Refactor

### Tech Stack nhận diện
- **Backend:** Node.js (ESM), Express 5, SQLite (`node:sqlite` WAL mode), `sharp`, `@napi-rs/canvas`, `worker_threads`, WinRT OCR pool.
- **Frontend:** Vue 3, Vite 6, Pinia, Vue Router, Tailwind CSS v4.
- **Lưu trữ ảnh:** `data/skins`, `data/effects`, `data/items`, `data/session_crops`, `data/saved_assets`, `data/saved_posters`, `.thumb_cache`.

### Các file đã dọn dẹp / refactor
| File | Thay đổi đã thực hiện |
| --- | --- |
| `src/http/upload-guard.js` *(mới)* | Tách toàn bộ logic kiểm tra bảo mật upload/ảnh/SSRF/XSS/Path Traversal thành module dùng chung duy nhất (`validateImageMagicBytes`, `isPrivateOrReservedIp`, `isSafeExternalUrlAsync`, `sanitizeTextInput`, `inspectInternalDataPath`, `UPLOAD_IMAGE_LIMITS`, `RENDER_IMAGE_LIMITS`). |
| `src/http/routes/scan.js` | Xóa dead code `parseJsonBody(req)` không dùng; bọc `try/catch` trả mã lỗi `400` gọn gàng cho ảnh hỏng / quá cỡ thay vì rơi xuống lỗi `500`. |
| `src/http/routes/library.js` | Bọc `try/catch` + dùng helper chuẩn hóa kiểm tra Magic Bytes & giới hạn pixel cho `/api/library/replace-skin-image` và `/api/library/upload-asset`. |
| `src/http/routes/auth.js` | Loại bỏ 5 dòng `console.log` in trực tiếp mã khôi phục mật khẩu plaintext ra stdout; thay bằng `logger.info` không lộ mã bí mật. |
| `frontend/src/views/EditorView.vue` | Xóa import thừa `HorizontalScroller` không còn sử dụng. |
| `frontend/src/components/editor/InteractivePosterEditor.vue` & `PosterLightboxModal.vue` | Thêm thuộc tính `crossorigin="anonymous"` lên thẻ `<img>` hiển thị poster để phòng lỗi Tainted Canvas khi xuất ảnh phía client. |

---

## 3. Phase 2 — Bảng Lỗ Hổng Bảo Mật Đã Tìm Thấy & Đã Vá

| ID | Mức độ | Nhóm lỗ hổng | Vị trí (File & Dòng) | Mô tả lỗ hổng | Cách đã vá |
| --- | --- | --- | --- | --- | --- |
| **VULN-01** | **CRITICAL** | IDOR + Path Traversal Bypass | `src/http/routes/render.js:20-42`<br>`src/renderer/asset-cache.js:52-70` | `payloadContainsForbiddenSavedPoster` chỉ kiểm tra `startsWith('/data/saved_posters/')` mà không chuẩn hóa dấu `/` đầu, `\\`, hay `..`. Trong khi `openCachedLocalAsset` tự cắt `/` đầu, đổi `\\` → `/` và cho đọc mọi file trong `DATA_DIR`. Kẻ tấn công chỉ cần gửi `"data/saved_posters/<victim>/poster.jpg"` hoặc `"/data/skins/../saved_posters/<victim>/poster.jpg"` vào `POST /api/render/preview` để ghép lậu ảnh riêng tư của user khác vào ảnh xem trước của mình, hoặc dò file nhạy cảm trong `DATA_DIR`. | Chuẩn hóa mọi chuỗi đường dẫn bằng `inspectInternalDataPath()` trong `src/http/upload-guard.js` (chặn `..`, `%2e`, `%5c`, `\\`, null byte, URL ngoài, không có `/` đầu). Áp dụng whitelist thư mục con (`RENDER_ALLOWED_DATA_SUBDIRS`) ngay trong `openCachedLocalAsset`. |
| **VULN-02** | **HIGH** | Upload tệp độc hại (SVG XSS / PHP / HTML / JS giả dạng ảnh) | `src/http/routes/scan.js:245-274`<br>`src/http/routes/library.js:130-146, 215-267`<br>`src/http/routes/garena.js:70-81` | Các endpoint upload raw binary chuyển thẳng buffer vào `sharp` mà không kiểm tra Magic Bytes. Vì `sharp` hỗ trợ `librsvg`, kẻ tấn công có thể tải lên file `.svg` chứa XSS/XML hoặc `.php`/`.html`/`.js` giả mạo ảnh. | Bổ sung `validateImageMagicBytes()` kiểm tra Magic Bytes thực tế cho đúng 5 định dạng raster an toàn (`JPEG`, `PNG`, `WebP`, `GIF`, `BMP`), từ chối ngay `<svg`, `<?xml`, `<html`, `<script`, `<?php` bằng HTTP `400` trước khi `sharp` chạm vào buffer. |
| **VULN-03** | **HIGH** | Pixel Flood / Decompression Bomb & Canvas OOM DoS | `src/pil/image.js:448-456`<br>`src/http/utils.js:320, 356`<br>`src/workers/image-job.js:81`<br>`src/renderer/render.js:392`<br>`src/http/routes/render.js:82-290`<br>`src/db/storage.js:527-578` | `openImage`, `convertImageBytes`, và `getThumb` tắt hoàn toàn giới hạn pixel (`limitInputPixels: false`). Một file PNG giả ~20KB khai báo `20000×20000` pixel hoặc payload `/api/render/preview` gửi 5.000 skin có thể làm tràn RAM (OOM crash) server. `restoreBackupZip` cũng thiếu giới hạn số file và tổng dung lượng giải nén (ZIP bomb). | Bật lại `limitInputPixels` và kiểm tra `meta.width`/`meta.height`/`width*height` trước khi decode (`UPLOAD_IMAGE_LIMITS`: 64MP, tối đa `12000×12000`; nội bộ tối đa `180MP`/`200MP`). Chặn SVG trong `openImage`. Giới hạn số lượng item (`skins <= 600`, `ua_thich <= 60`, ...) và kích thước canvas tối đa (`14000×32000`, `<= 180MP`) trong `renderPoster`. Giới hạn ZIP backup (`<= 50,000` mục, `<= 1.5GB` uncompressed). |
| **VULN-04** | **HIGH** | SSRF Bypass (DNS Rebinding / CGNAT / IPv6 / IP mã hóa số) | `src/http/routes/garena.js:27-87` | `isSafeExternalAvatarUrl` chỉ lọc chuỗi hostname bằng regex IPv4 cơ bản, không phân giải DNS để kiểm tra IP thật (dễ bị vượt qua bởi domain trỏ về `127.0.0.1` / `169.254.169.254`, IP dạng số nguyên `2130706433`, hex `0x7f000001`, CGNAT `100.64.0.0/10`, hoặc IPv6 `::1`/`fe80::`). Ngoài ra chưa kiểm Magic Bytes và pixel limit trên buffer tải về. | Thay bằng `isSafeExternalUrlAsync()` kiểm tra chặt scheme/port/credentials + gọi `dns.promises.lookup(..., { all: true })` xác minh **mọi IP trả về** đều thuộc dải public unicast trên từng bước redirect; kết hợp `validateImageMagicBytes` và `sharp(buf, { limitInputPixels: 25_000_000 })`. |
| **VULN-05** | **MEDIUM** | Rò rỉ mã khôi phục mật khẩu plaintext ra Console Log | `src/http/routes/auth.js:228-234` | `POST /api/auth/request-reset` in trực tiếp mã khôi phục 6 số bằng `console.log` ra stdout/log hệ thống. | Thay bằng `logger.info` chỉ ghi nhận sự kiện tạo mã (mã vẫn lưu offline trong `data/RESET_CODE.txt` cho Admin nội bộ). |
| **VULN-06** | **MEDIUM** | Thiếu làm sạch đầu vào `account_name` (Stored XSS / Control Chars) | `src/http/routes/accounts.js:137-141`<br>`src/http/routes/render.js`<br>`src/db/storage.js:158` | Tên poster (`account_name`) chưa lọc bỏ thẻ HTML (`<script>`, `<img>`, `<`, `>`) và ký tự điều khiển ở backend. (Ghi chú: Frontend Vue không dùng `v-html`/`innerHTML` và toàn bộ truy vấn SQL trong `src/db/*.js` đã dùng Prepared Statements / Parameterized Queries.) | Bổ sung `sanitizeTextInput()` lọc sạch thẻ HTML, dấu `<`/`>`, ký tự điều khiển trên `/api/accounts/rename`, `/api/render`, `/api/render/enqueue`, và `saveOrUpdateAccount`. |
| **VULN-07** | **LOW** | Hardcoded Garena Client Keys | `src/garena/config.js:127-162`<br>`.env.example` | Các key client Garena (`GOP_CLIENT_KEY`, `MSDK_SDK_KEY`, `GCLOUD_GAME_KEY`, `DATADOME_SDK_KEY`, `SHOPEE_CAPTCHA_KEY`) chỉ đặt cứng trong source. | Hỗ trợ ghi đè qua biến môi trường `process.env.GARENA_*` (giữ fallback mặc định để tương thích 100%) và bổ sung chú thích vào `.env.example`. |

---

## 4. Phase 3 & Phase 4 — Kết Quả Kiểm Thử Tự Động & Build Cuối

### 1. Bộ test mới (`tests/overnight_audit/security_and_functional.test.js`)
- **Kết quả:** **6/6 PASS** (`0` fail, thoát sạch trong `0.46s`, không để lại server chạy ngầm).
  - ✅ Core Functional: Upload PNG hợp lệ → Render & lưu poster vào SQLite → Export tải ảnh có Magic Bytes hợp lệ.
  - ✅ Malicious Upload Guard: Chặn SVG XSS, PHP shell, HTML XSS, JS, file rỗng trên `/api/scan-one`, `/api/library/upload-asset`, `/api/library/replace-skin-image` (đều trả `400`).
  - ✅ Pixel Flood / Canvas DoS Guard: Chặn PNG giả `20000×20000` pixel (`400`) và payload 650 skins trên `/api/render/preview` (`400`).
  - ✅ IDOR & Path Traversal Defense: Chặn cả 4 biến thể đường dẫn (`data/saved_posters/...`, `/data/skins/../saved_posters/...`, `\data\saved_posters\...`) trên `/api/render/preview` (`403`), chặn đổi tên/xóa chéo user (`403`), chặn đọc `/data/studio.db` và `/data/../.env` qua `openCachedLocalAsset`.
  - ✅ XSS & SQL Injection Sanitization: Lọc sạch `<script>`/`<img ...>` trong `account_name`, đảm bảo payload SQLi không làm ảnh hưởng bảng `accounts`.
  - ✅ SSRF Guard: Chặn toàn bộ 13 payload loopback, RFC1918, cloud metadata `169.254.169.254`, CGNAT, IPv6, decimal/hex IP, `file://`, credentials URL, và non-standard port.

### 2. Bộ test hiện có của dự án
- ✅ `tests/phase1-http.test.js` — **PASS**
- ✅ `tests/phase2-db-auth.test.js` — **PASS**
- ✅ `tests/phase4-ocr.test.js` — **PASS**
- ✅ `tests/phase5-scan-parity.test.js` — **PASS** (10/10 fixture screens)
- ✅ `tests/phase6-render-parity.test.js` — **PASS** (MAE `1.892 / 255`)
- ✅ `tests/phase7-workers-perf.test.js` — **PASS**
- ✅ `tests/phase9-security.test.js` — **PASS** (17/17 security cases I-1 → I-11 & Section III)
- ✅ `tests/phase10-dashboard-account.test.js` — **PASS**
- ✅ `tests/phase11-quota-limit.test.js` — **PASS**
- ✅ `tests/phase12-per-image-billing-layout.test.js` — **PASS**
- ✅ `tests/phase13-adaptive-queue.test.js` — **PASS**
- ✅ `tests/phase14-defaults-storage.test.js` — **PASS**

### 3. Build & Syntax Check cuối cùng
- ✅ `node --check` trên toàn bộ file `.js` trong `src/` và `server.js`: **PASS (0 lỗi cú pháp)**.
- ✅ Build frontend Vue 3 + Tailwind v4 vào `public/`: **PASS (`91 modules`, 3.92s)** — toàn bộ file mới đã được xuất ra `public/assets/`.

---

## 5. Unresolved Issues / Lưu Ý Hạ Tầng (Không phải lỗi từ bản vá)

1. **`node_modules` của các gói `devDependencies` trên ổ Google Drive (`G:\`) bị 0 byte:**
   - Nhiều file `package.json` trong `node_modules` (như `vite`, `tailwindcss`, `vue`, `pinia`, `rollup`, `@vitejs/plugin-vue`) hiện có dung lượng `0 byte` (khả năng do Google Drive sync chưa tải đủ nội dung file). Runtime dependencies (`express`, `sharp`, `@napi-rs/canvas`, `archiver`, `yauzl`) vẫn nguyên vẹn nên server production (`CHAY_LOCAL.bat`) chạy bình thường.
   - Bản build `public/` trong đợt audit này đã được biên dịch sạch thông qua môi trường Vite tạm trên ổ `C:` và xuất thẳng ra `public/`. Khi cần chạy `npm run build` hoặc `CHAY_DEV_VUE.bat` trực tiếp trong thư mục dự án, hãy chạy lại `npm ci` (hoặc cài lại `devDependencies` sau khi Google Drive đồng bộ xong).
2. **`tests/phase8-garena.test.js` dòng 444 (1 test case phụ thuộc trạng thái DB thật):**
   - Test `HTTP routes /api/garena/* auth, check-skins & admin settings guard` trong file test cũ không đặt `DATA_DIR` tạm mà dùng trực tiếp `data/studio.db` thật. Khi DB thật đang bật `limit_enabled = true`, tài khoản mock `usr_1` không tồn tại trong DB thật nên `checkGarenaPlanQuota` trả về `401` thay vì `200`. Đây là lỗi cách ly môi trường có sẵn của file test cũ (4/5 test khác trong `phase8-garena.test.js` đều PASS), không sửa vào file test cũ để giữ nguyên trạng thái gốc.
3. **`tests/phase3-pil-py-sigs.test.js` đọc 723 ảnh skin qua Google Drive:**
   - 5/5 test thuật toán PIL/NumPy/Python trong `phase3` pass ngay trong `<20ms`, riêng bài test cuối quét toàn bộ 723 ảnh trong `data/skins/` qua ổ mạng Google Drive mất >90s I/O nên đã dừng theo guardrail chống treo; các hàm này vẫn được kiểm chứng gián tiếp qua `phase5-scan-parity` và `phase6-render-parity` (cả hai đều PASS).
