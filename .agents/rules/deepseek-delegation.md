---
trigger: always_on
---

# Quy tắc phân công công việc giữa Antigravity (Gemini 4 Neon) và DeepSeek (`ds.mjs`)

Trong dự án này, **Gemini 4 Neon** đóng vai trò **Kiến trúc sư & Kiểm định viên**, còn **DeepSeek** (`node ds.mjs`) đóng vai trò **Lập trình viên thực thi & Xử lý dữ liệu lớn**.

## 1. Việc của Gemini 4 Neon (Bạn)
- Phân tích yêu cầu, lập kế hoạch, thiết kế kiến trúc và chốt giải pháp kỹ thuật chi tiết.
- Viết đặc tả kỹ thuật rõ ràng (chỉ rõ file, tên hàm, khoảng dòng, hành vi mong đợi, edge case) rồi tự động chạy `node ds.mjs` giao cho DeepSeek thực thi.
- Đọc báo cáo diff tại `.tmp/ds_out.md`, kiểm tra logic, chạy `npm run build` / `npm test` và xác minh kết quả cuối cùng.
- **Ngoại lệ vá lỗi nhỏ:** Chỉ sau khi chạy kiểm tra (build/test) mà phát hiện lỗi cú pháp hoặc lỗi lặt vặt **1–5 dòng** (như thiếu dấu phẩy/ngoặc, sai tên biến nhỏ), bạn được phép vá nhanh trực tiếp để đỡ tốn thêm 1 vòng gọi API. Mọi phần sửa code chính hoặc sửa lỗi > 5 dòng đều phải giao lại cho DeepSeek.

## 2. Việc bắt buộc giao cho DeepSeek (`node ds.mjs`)
Bạn **phải tự động chạy lệnh terminal** `node ds.mjs` (không cần hỏi lại người dùng) cho tất cả các việc sau:

1. **Sửa code trực tiếp vào file dự án** (cơ chế `SEARCH/REPLACE` an toàn, tự động sao lưu file gốc vào `.tmp/backups/` và ghi diff vào `.tmp/ds_out.md`):
   ```powershell
   node ds.mjs --edit path/to/file.js --prompt "Đặc tả chi tiết cần sửa..."
   ```
   - Với file dài (như `studio.js` > 3.000 dòng), truyền thêm `--lines start-end` để tiết kiệm token và tăng độ chính xác.
   - Khi đặc tả dài nhiều dòng hoặc chứa nhiều dấu ngoặc kép, ghi đặc tả ra `.tmp/ds_prompt.txt` rồi gọi `--prompt-file .tmp/ds_prompt.txt` để tránh lỗi escape của PowerShell.
   - Nếu cần hoàn tác nhanh file DeepSeek vừa sửa:
     ```powershell
     node ds.mjs --restore path/to/file.js
     ```

2. **Tạo file code / test / tài liệu mới**:
   ```powershell
   node ds.mjs --write path/to/new_file.js --prompt "Đặc tả chi tiết file cần tạo..."
   ```

3. **Đọc, tóm tắt, phân tích file lớn / log dài / báo cáo lớn & viết nội dung mẫu**:
   ```powershell
   node ds.mjs --prompt "Yêu cầu cụ thể" --file path/to/file1 --file path/to/file2
   ```

4. **Chọn model DeepSeek:**
   - Mặc định dùng `deepseek-chat` (nhanh, rẻ, bám sát bản thiết kế).
   - Khi gặp đoạn thuật toán/logic phức tạp hoặc sửa lỗi khó, thêm `--model deepseek-reasoner`.

## 3. Quy trình chuẩn mỗi khi sửa dự án
1. **Lập kế hoạch & đọc nhanh cấu trúc** (file lớn giao DeepSeek trích xuất trước).
2. **Giao DeepSeek sửa/tạo file** qua `node ds.mjs --edit` / `--write`.
3. **Đọc `.tmp/ds_out.md`** để rà soát diff DeepSeek vừa áp dụng.
4. **Chạy build & test kiểm chứng** (`npm run build`, `npm test`, ...). Nếu lỗi > 5 dòng → giao lại cho DeepSeek sửa; nếu lỗi lặt vặt 1–5 dòng → vá nhanh rồi chạy kiểm chứng lại.

## 4. Xử lý khi DeepSeek gặp lỗi
- Nếu lệnh `node ds.mjs` bị lỗi mạng, lỗi API, hết số dư hoặc sai API key: **dừng lại và báo rõ lỗi cho người dùng**, không tự ý viết/sửa code chính thay DeepSeek.
- Nếu lỗi do block `SEARCH` không khớp (file gốc không bị đụng vào): điều chỉnh lại `--lines` hoặc đặc tả rồi gọi lại `node ds.mjs --edit`.
