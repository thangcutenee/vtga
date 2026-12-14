import net from 'node:net';
import tls from 'node:tls';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

const DEFAULT_PORT = 465;
const DEFAULT_FROM_NAME = 'AoV Poster Studio';
const DEFAULT_TIMEOUT_MS = 15000;

function parseBool(value) {
  if (value === undefined || value === null) return undefined;
  const s = String(value).trim().toLowerCase();
  if (s === '') return undefined;
  if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return true;
  if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
  return undefined;
}

function unquote(value) {
  let s = String(value ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s;
}

function loadFallbackEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  const result = {};
  if (!fs.existsSync(envPath)) return result;

  let content;
  try {
    content = fs.readFileSync(envPath, 'utf8');
  } catch {
    return result;
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const idx = line.indexOf('=');
    if (idx === -1) continue;

    let key = line.slice(0, idx).trim();
    if (key.startsWith('export ')) key = key.slice(7).trim();
    if (!key.startsWith('SMTP_')) continue;

    let val = line.slice(idx + 1).trim();
    if (!val.startsWith('"') && !val.startsWith("'")) {
      val = val.replace(/\s+#.*$/, '');
    }
    result[key] = unquote(val);
  }

  return result;
}

function readEnv(key) {
  const current = process.env[key];
  if (current !== undefined && String(current).trim() !== '') {
    return String(current).trim();
  }

  if (String(process.env.SMTP_HOST ?? '').trim() === '') {
    const fallback = loadFallbackEnv();
    if (fallback[key] !== undefined) {
      const v = String(fallback[key]).trim();
      if (v !== '') return v;
    }
  }

  return current !== undefined ? String(current).trim() : '';
}

export function getSmtpConfig() {
  const host = readEnv('SMTP_HOST');

  const portRaw = readEnv('SMTP_PORT');
  const parsedPort = Number.parseInt(portRaw, 10);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : DEFAULT_PORT;

  const secureRaw = parseBool(readEnv('SMTP_SECURE'));
  const secure = secureRaw !== undefined ? secureRaw : port === 465;

  const user = readEnv('SMTP_USER');
  const pass = readEnv('SMTP_PASS');

  let from = readEnv('SMTP_FROM');
  if (!from) from = user;

  const fromName = readEnv('SMTP_FROM_NAME') || DEFAULT_FROM_NAME;

  const rejectRaw = parseBool(readEnv('SMTP_REJECT_UNAUTHORIZED'));
  const rejectUnauthorized = rejectRaw !== undefined ? rejectRaw : true;

  return {
    host,
    port,
    secure,
    user,
    pass,
    from,
    fromName,
    rejectUnauthorized,
  };
}

export function isSmtpConfigured() {
  const cfg = getSmtpConfig();
  return Boolean(cfg.host && cfg.user && cfg.pass);
}

export function getSmtpConfigSummary() {
  const cfg = getSmtpConfig();
  return {
    configured: Boolean(cfg.host && cfg.user && cfg.pass),
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    user: cfg.user,
    from: cfg.from,
    from_name: cfg.fromName,
  };
}

function sanitizeHeader(value) {
  return String(value ?? '')
    .replace(/\r|\n/g, ' ')
    .trim();
}

function encodeRfc2047(value) {
  const clean = sanitizeHeader(value);
  if (!clean) return '';
  const b64 = Buffer.from(clean, 'utf8').toString('base64');
  return `=?UTF-8?B?${b64}?=`;
}

function wrapBase64(b64) {
  const lines = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

function dotStuff(body) {
  return body
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
}

export function buildMimeMessage({ fromName, fromEmail, to, subject, text, html }) {
  const safeTo = sanitizeHeader(to);
  const safeFromEmail = sanitizeHeader(fromEmail);
  const safeFromName = sanitizeHeader(fromName);
  const safeSubject = sanitizeHeader(subject);

  const fromHeader = safeFromName
    ? `${encodeRfc2047(safeFromName)} <${safeFromEmail}>`
    : `<${safeFromEmail}>`;

  const boundary = `----=_Part_${crypto.randomBytes(12).toString('hex')}`;
  const messageId = `<${crypto.randomBytes(12).toString('hex')}@${(safeFromEmail.split('@')[1] || 'localhost').replace(/[^a-zA-Z0-9.-]/g, '')}>`;

  const textB64 = wrapBase64(Buffer.from(String(text ?? ''), 'utf8').toString('base64'));
  const htmlB64 = wrapBase64(Buffer.from(String(html ?? ''), 'utf8').toString('base64'));

  const lines = [
    `From: ${fromHeader}`,
    `To: <${safeTo}>`,
    `Subject: ${encodeRfc2047(safeSubject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    textB64,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    htmlB64,
    '',
    `--${boundary}--`,
    '',
  ];

  return dotStuff(lines.join('\r\n'));
}

function createSmtpReader(socket) {
  let buffer = '';
  const queue = [];
  const waiters = [];

  function flushLines() {
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      queue.push(line);
    }
    drainWaiters();
  }

  function drainWaiters() {
    if (!waiters.length) return;

    const lastLineIdx = (() => {
      for (let i = 0; i < queue.length; i++) {
        if (/^\d{3} /.test(queue[i])) return i;
      }
      return -1;
    })();

    if (lastLineIdx === -1) return;

    const lines = queue.splice(0, lastLineIdx + 1);
    const waiter = waiters.shift();
    waiter.resolve(lines);
    drainWaiters();
  }

  function onData(chunk) {
    buffer += chunk.toString('utf8');
    flushLines();
  }

  function onError(err) {
    while (waiters.length) {
      waiters.shift().reject(err);
    }
  }

  function onClose() {
    while (waiters.length) {
      waiters.shift().reject(new Error('Kết nối SMTP bị đóng đột ngột.'));
    }
  }

  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);

  return {
    readResponse(timeoutMs = DEFAULT_TIMEOUT_MS) {
      return new Promise((resolve, reject) => {
        const waiter = {
          resolve: (lines) => {
            clearTimeout(timer);
            resolve({
              code: Number.parseInt(lines[lines.length - 1].slice(0, 3), 10),
              lines,
              text: lines.join('\n'),
            });
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        };

        const timer = setTimeout(() => {
          const i = waiters.indexOf(waiter);
          if (i !== -1) waiters.splice(i, 1);
          reject(new Error('Hết thời gian chờ phản hồi từ máy chủ SMTP (timeout 15 giây).'));
        }, timeoutMs);

        waiters.push(waiter);
        drainWaiters();
      });
    },
    detach() {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    },
  };
}

function smtpError(step, resp) {
  const detail = resp?.text ? String(resp.text).replace(/\r?\n/g, ' | ') : 'Không có phản hồi';
  const code = resp?.code ?? 'N/A';
  return new Error(`SMTP lỗi ở bước ${step} (mã ${code}): ${detail}`);
}

function sendRawLine(socket, line) {
  return new Promise((resolve, reject) => {
    try {
      socket.write(`${line}\r\n`, 'utf8', (err) => {
        if (err) reject(err);
        else resolve();
      });
    } catch (err) {
      reject(err);
    }
  });
}

async function expectCode(reader, step, socket, line, expected) {
  if (line !== undefined) {
    await sendRawLine(socket, line);
  }

  const resp = await reader.readResponse();
  const allowed = Array.isArray(expected) ? expected : [expected];
  if (!allowed.includes(resp.code)) {
    throw smtpError(step, resp);
  }
  return resp;
}

function waitForSocketEvent(socket, onReady, eventName = 'secureConnect') {
  return new Promise((resolve, reject) => {
    const onEvent = () => {
      cleanup();
      resolve(socket);
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      socket.off(eventName, onEvent);
      socket.off('error', onError);
    };
    socket.once(eventName, onEvent);
    socket.once('error', onError);
    try {
      onReady();
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}

export async function sendViaRawSmtp(cfg, { to, subject, text, html }) {
  const safeTo = sanitizeHeader(to);
  const fromEmail = sanitizeHeader(cfg.from || cfg.user);
  const fromName = sanitizeHeader(cfg.fromName || DEFAULT_FROM_NAME);

  if (!cfg.host) throw new Error('Chưa cấu hình SMTP_HOST.');
  if (!cfg.user || !cfg.pass) throw new Error('Chưa cấu hình SMTP_USER hoặc SMTP_PASS.');
  if (!safeTo.includes('@')) throw new Error('Địa chỉ người nhận không hợp lệ.');

  let socket = null;
  let reader = null;
  let settled = false;

  const timeoutHandle = (sock) => {
    const t = setTimeout(() => {
      if (!settled) {
        try { sock.destroy(new Error('SMTP timeout')); } catch { /* noop */ }
      }
    }, DEFAULT_TIMEOUT_MS);
    if (typeof t.unref === 'function') t.unref();
    return t;
  };

  let globalTimer = null;

  try {
    if (cfg.secure) {
      socket = await waitForSocketEvent(
        tls.connect({
          host: cfg.host,
          port: cfg.port,
          servername: cfg.host,
          rejectUnauthorized: cfg.rejectUnauthorized !== false,
        }),
        () => {},
        'secureConnect',
      );
    } else {
      socket = await waitForSocketEvent(
        net.connect({ host: cfg.host, port: cfg.port }),
        () => {},
        'connect',
      );
    }

    globalTimer = timeoutHandle(socket);

    socket.on('error', () => { /* handled via reader */ });

    // Greeting
    reader = createSmtpReader(socket);
    const greeting = await reader.readResponse();
    if (greeting.code !== 220) {
      throw smtpError('chào (greeting)', greeting);
    }

    const ehloName = (fromEmail.split('@')[1] || 'localhost').replace(/[^a-zA-Z0-9.-]/g, '') || 'localhost';

    // EHLO first round
    let ehloResp;
    if (cfg.secure) {
      ehloResp = await expectCode(reader, 'EHLO', socket, `EHLO ${ehloName}`, 250);
    } else {
      ehloResp = await expectCode(reader, 'EHLO', socket, `EHLO ${ehloName}`, 250);
    }

    // STARTTLS for non-secure
    if (!cfg.secure && /STARTTLS/i.test(ehloResp.text)) {
      await expectCode(reader, 'STARTTLS', socket, 'STARTTLS', 220);

      reader.detach();
      if (globalTimer) clearTimeout(globalTimer);

      const plainSocket = socket;
      socket = await waitForSocketEvent(
        tls.connect({
          socket: plainSocket,
          servername: cfg.host,
          rejectUnauthorized: cfg.rejectUnauthorized !== false,
        }),
        () => {},
        'secureConnect',
      );

      globalTimer = timeoutHandle(socket);
      socket.on('error', () => {});

      reader = createSmtpReader(socket);
      ehloResp = await expectCode(reader, 'EHLO sau STARTTLS', socket, `EHLO ${ehloName}`, 250);
    } else if (!cfg.secure) {
      // Không hỗ trợ STARTTLS: cảnh báo nhẹ nhưng vẫn tiếp tục (một số mail server nội bộ chấp nhận)
      console.warn('[mailer] Máy chủ SMTP không hỗ trợ STARTTLS; sẽ gửi ở dạng không mã hóa lớp transport.');
    }

    // AUTH
    const authLine = (ehloResp.lines || []).find((l) => /^\d{3}[- ]AUTH/i.test(l)) || '';
    const supportsLogin = /LOGIN/i.test(authLine);
    const supportsPlain = /PLAIN/i.test(authLine);

    if (supportsLogin || (!supportsLogin && !supportsPlain)) {
      await expectCode(reader, 'AUTH LOGIN', socket, 'AUTH LOGIN', 334);
      await expectCode(reader, 'AUTH LOGIN (user)', socket, Buffer.from(cfg.user, 'utf8').toString('base64'), 334);
      await expectCode(reader, 'AUTH LOGIN (pass)', socket, Buffer.from(cfg.pass, 'utf8').toString('base64'), 235);
    } else {
      const token = Buffer.from(`\u0000${cfg.user}\u0000${cfg.pass}`, 'utf8').toString('base64');
      await expectCode(reader, 'AUTH PLAIN', socket, `AUTH PLAIN ${token}`, 235);
    }

    // Envelope
    await expectCode(reader, 'MAIL FROM', socket, `MAIL FROM:<${fromEmail}>`, [250, 251]);
    await expectCode(reader, 'RCPT TO', socket, `RCPT TO:<${safeTo}>`, [250, 251]);

    // DATA
    await expectCode(reader, 'DATA', socket, 'DATA', 354);

    const mime = buildMimeMessage({
      fromName,
      fromEmail,
      to: safeTo,
      subject,
      text,
      html,
    });

    await sendRawLine(socket, `${mime}\r\n.`);
    const dataDone = await reader.readResponse();
    if (dataDone.code !== 250) {
      throw smtpError('DATA (gửi nội dung)', dataDone);
    }

    // QUIT (best-effort)
    try {
      await sendRawLine(socket, 'QUIT');
      await reader.readResponse(Math.min(DEFAULT_TIMEOUT_MS, 3000));
    } catch { /* ignore */ }

    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Gửi email thất bại: ${msg}`);
  } finally {
    settled = true;
    if (globalTimer) clearTimeout(globalTimer);
    try { reader?.detach(); } catch { /* noop */ }
    try { socket?.destroy(); } catch { /* noop */ }
  }
}

export async function sendMail({ to, subject, text, html }) {
  const cfg = getSmtpConfig();
  if (!isSmtpConfigured()) {
    throw new Error('Chưa cấu hình SMTP trong file .env (cần SMTP_HOST, SMTP_USER, SMTP_PASS).');
  }

  const safeTo = String(to ?? '').trim();
  if (!safeTo || !safeTo.includes('@') || /[\r\n]/.test(safeTo)) {
    throw new Error('Địa chỉ người nhận (to) không hợp lệ.');
  }

  const plainText = text ?? '';
  const htmlBody = html ?? '';

  let nodemailer = null;
  try {
    const mod = await import('nodemailer');
    nodemailer = mod?.default ?? mod;
  } catch {
    nodemailer = null;
  }

  if (nodemailer && typeof nodemailer.createTransport === 'function') {
    const transport = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: {
        user: cfg.user,
        pass: cfg.pass,
      },
      tls: {
        rejectUnauthorized: cfg.rejectUnauthorized !== false,
      },
      connectionTimeout: DEFAULT_TIMEOUT_MS,
      greetingTimeout: DEFAULT_TIMEOUT_MS,
      socketTimeout: DEFAULT_TIMEOUT_MS,
    });

    await transport.sendMail({
      from: cfg.fromName ? `"${cfg.fromName.replace(/"/g, '')}" <${cfg.from}>` : cfg.from,
      to: safeTo,
      subject,
      text: plainText,
      html: htmlBody,
    });

    return { ok: true, provider: 'nodemailer', to: safeTo };
  }

  await sendViaRawSmtp(cfg, { to: safeTo, subject, text: plainText, html: htmlBody });
  return { ok: true, provider: 'native-smtp', to: safeTo };
}

function formatVietnamTime(date = new Date()) {
  try {
    const fmt = new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    return fmt.format(date);
  } catch {
    return date.toISOString();
  }
}

export async function sendPasswordResetEmail({ to, code, expiresMinutes = 15 }) {
  const safeCode = String(code ?? '').trim();
  if (!safeCode) {
    throw new Error('Thiếu mã khôi phục mật khẩu (code).');
  }

  const cfg = getSmtpConfig();
  const brand = cfg.fromName || DEFAULT_FROM_NAME;
  const subject = `[${brand}] Mã khôi phục mật khẩu của bạn`;

  const text = [
    `Xin chào,`,
    ``,
    `Bạn (hoặc ai đó) vừa yêu cầu khôi phục mật khẩu cho tài khoản ${brand}.`,
    `Mã xác nhận của bạn là: ${safeCode}`,
    ``,
    `Mã này có hiệu lực trong ${expiresMinutes} phút.`,
    `Vui lòng nhập mã này vào trang đặt lại mật khẩu để tạo mật khẩu mới.`,
    ``,
    `Nếu bạn KHÔNG yêu cầu khôi phục mật khẩu, hãy bỏ qua email này.`,
    `Tuyệt đối không chia sẻ mã xác nhận cho bất kỳ ai.`,
    ``,
    `Trân trọng,`,
    brand,
  ].join('\n');

  const html = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Mã khôi phục mật khẩu</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f7fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2937;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f7fb;padding:32px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:14px;box-shadow:0 6px 24px rgba(15,23,42,0.08);overflow:hidden;">
          <tr>
            <td style="padding:28px 32px 8px 32px;">
              <div style="font-size:18px;font-weight:700;color:#111827;">${brand}</div>
              <div style="height:1px;background-color:#e5e7eb;margin-top:16px;"></div>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 32px 8px 32px;">
              <h1 style="margin:0 0 8px 0;font-size:20px;line-height:28px;color:#111827;">Khôi phục mật khẩu</h1>
              <p style="margin:0 0 18px 0;font-size:15px;line-height:22px;color:#374151;">
                Xin chào, chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản của bạn.
                Hãy dùng mã xác nhận bên dưới để tiếp tục.
              </p>
              <div style="text-align:center;margin:22px 0 18px 0;">
                <div style="display:inline-block;padding:14px 22px;background-color:#eef2ff;border:1px dashed #6366f1;border-radius:12px;">
                  <span style="font-family:'Courier New',Courier,monospace;font-size:30px;font-weight:700;letter-spacing:8px;color:#3730a3;user-select:all;-webkit-user-select:all;">${safeCode}</span>
                </div>
              </div>
              <p style="margin:0 0 10px 0;font-size:14px;line-height:20px;color:#4b5563;">
                Mã xác nhận có hiệu lực trong <strong>${expiresMinutes} phút</strong> kể từ thời điểm gửi.
              </p>
              <p style="margin:0 0 18px 0;font-size:14px;line-height:20px;color:#4b5563;">
                Vui lòng nhập mã trên vào trang đặt lại mật khẩu để tạo mật khẩu mới.
              </p>
              <div style="padding:12px 14px;background-color:#fef3c7;border:1px solid #fde68a;border-radius:10px;font-size:13px;line-height:19px;color:#92400e;">
                Nếu bạn <strong>không</strong> yêu cầu khôi phục mật khẩu, hãy bỏ qua email này.
                Tuyệt đối không chia sẻ mã xác nhận cho bất kỳ ai.
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:22px 32px 28px 32px;">
              <p style="margin:0;font-size:13px;line-height:19px;color:#6b7280;">
                Trân trọng,<br />
                <strong style="color:#374151;">${brand}</strong>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return sendMail({ to, subject, text, html });
}

export async function sendTestEmail({ to }) {
  const cfg = getSmtpConfig();
  const brand = cfg.fromName || DEFAULT_FROM_NAME;
  const fromAddr = cfg.from || cfg.user;
  const sentAt = formatVietnamTime(new Date());

  const subject = `[${brand}] Kiểm tra kết nối Email SMTP thành công`;

  const text = [
    `Xin chào,`,
    ``,
    `Đây là email kiểm tra tự động từ hệ thống ${brand}.`,
    `Kết nối SMTP đã hoạt động thành công.`,
    ``,
    `- Máy chủ SMTP: ${cfg.host}:${cfg.port} (${cfg.secure ? 'SSL/TLS' : 'STARTTLS/không mã hóa'})`,
    `- Tài khoản gửi: ${fromAddr}`,
    `- Người nhận kiểm tra: ${to}`,
    `- Thời gian gửi (giờ Việt Nam): ${sentAt}`,
    ``,
    `Từ thời điểm này, hệ thống đã sẵn sàng gửi email mã khôi phục mật khẩu cho người dùng.`,
    ``,
    `Trân trọng,`,
    brand,
  ].join('\n');

  const html = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Kiểm tra kết nối SMTP</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f7fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2937;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f7fb;padding:32px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:14px;box-shadow:0 6px 24px rgba(15,23,42,0.08);overflow:hidden;">
          <tr>
            <td style="padding:28px 32px 8px 32px;">
              <div style="font-size:18px;font-weight:700;color:#111827;">${brand}</div>
              <div style="height:1px;background-color:#e5e7eb;margin-top:16px;"></div>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 32px 12px 32px;">
              <h1 style="margin:0 0 10px 0;font-size:20px;line-height:28px;color:#111827;">Kết nối SMTP thành công</h1>
              <p style="margin:0 0 16px 0;font-size:15px;line-height:22px;color:#374151;">
                Xin chào, đây là email kiểm tra tự động từ hệ thống <strong>${brand}</strong>.
                Máy chủ SMTP của bạn đã kết nối thành công và sẵn sàng gửi email mã khôi phục mật khẩu.
              </p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;">
                <tr>
                  <td style="padding:10px 14px;background-color:#f9fafb;font-size:13px;color:#6b7280;width:44%;border-bottom:1px solid #e5e7eb;">Máy chủ SMTP</td>
                  <td style="padding:10px 14px;font-size:14px;color:#111827;border-bottom:1px solid #e5e7eb;">${cfg.host}:${cfg.port}</td>
                </tr>
                <tr>
                  <td style="padding:10px 14px;background-color:#f9fafb;font-size:13px;color:#6b7280;border-bottom:1px solid #e5e7eb;">Chế độ bảo mật</td>
                  <td style="padding:10px 14px;font-size:14px;color:#111827;border-bottom:1px solid #e5e7eb;">${cfg.secure ? 'SSL/TLS (implicit)' : 'STARTTLS / không mã hóa'}</td>
                </tr>
                <tr>
                  <td style="padding:10px 14px;background-color:#f9fafb;font-size:13px;color:#6b7280;border-bottom:1px solid #e5e7eb;">Tài khoản gửi</td>
                  <td style="padding:10px 14px;font-size:14px;color:#111827;border-bottom:1px solid #e5e7eb;">${fromAddr}</td>
                </tr>
                <tr>
                  <td style="padding:10px 14px;background-color:#f9fafb;font-size:13px;color:#6b7280;border-bottom:1px solid #e5e7eb;">Người nhận kiểm tra</td>
                  <td style="padding:10px 14px;font-size:14px;color:#111827;border-bottom:1px solid #e5e7eb;">${to}</td>
                </tr>
                <tr>
                  <td style="padding:10px 14px;background-color:#f9fafb;font-size:13px;color:#6b7280;">Thời gian gửi (giờ Việt Nam)</td>
                  <td style="padding:10px 14px;font-size:14px;color:#111827;">${sentAt}</td>
                </tr>
              </table>
              <p style="margin:16px 0 0 0;font-size:14px;line-height:20px;color:#374151;">
                Từ thời điểm này, hệ thống sẵn sàng gửi mã khôi phục mật khẩu tới người dùng.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 32px 28px 32px;">
              <p style="margin:0;font-size:13px;line-height:19px;color:#6b7280;">
                Trân trọng,<br />
                <strong style="color:#374151;">${brand}</strong>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return sendMail({ to, subject, text, html });
}

export default {
  getSmtpConfig,
  isSmtpConfigured,
  getSmtpConfigSummary,
  buildMimeMessage,
  sendViaRawSmtp,
  sendMail,
  sendPasswordResetEmail,
  sendTestEmail,
};
