import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import zlib from 'node:zlib';

/**
 * Parse a proxy URL: http(s)://[user:pass@]host:port or socks5(h)://[user:pass@]host:port.
 * Also accepts bare host:port or host:port:user:pass shorthand common in VN proxy lists.
 */
export function parseProxyUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let normalized = s;
  if (!/^[a-z0-9+.-]+:\/\//i.test(normalized)) {
    const parts = normalized.split(':');
    if (parts.length === 4) {
      normalized = `http://${encodeURIComponent(parts[2])}:${encodeURIComponent(parts[3])}@${parts[0]}:${parts[1]}`;
    } else if (parts.length === 2) {
      normalized = `http://${parts[0]}:${parts[1]}`;
    } else {
      normalized = `http://${normalized}`;
    }
  }
  const u = new URL(normalized);
  const proto = u.protocol.replace(':', '').toLowerCase();
  if (!['http', 'https', 'socks5', 'socks5h'].includes(proto)) {
    throw new Error(`Unsupported proxy protocol: ${proto}`);
  }
  const port = Number.parseInt(u.port, 10) || (proto === 'https' ? 443 : proto.startsWith('socks') ? 1080 : 8080);
  return {
    raw: s,
    protocol: proto,
    host: u.hostname,
    port,
    username: decodeURIComponent(u.username || ''),
    password: decodeURIComponent(u.password || ''),
  };
}

function connectHttpTunnel(proxy, targetHost, targetPort, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: proxy.host, port: proxy.port });
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) {
        socket.destroy();
        reject(err);
      } else {
        resolve(val);
      }
    };
    const timer = setTimeout(() => finish(new Error(`Proxy CONNECT timeout (${proxy.host}:${proxy.port})`)), timeoutMs);
    socket.on('error', (err) => finish(err));

    socket.once('connect', () => {
      const lines = [`CONNECT ${targetHost}:${targetPort} HTTP/1.1`, `Host: ${targetHost}:${targetPort}`];
      if (proxy.username || proxy.password) {
        const token = Buffer.from(`${proxy.username}:${proxy.password}`, 'utf8').toString('base64');
        lines.push(`Proxy-Authorization: Basic ${token}`);
      }
      lines.push('Proxy-Connection: Keep-Alive', '', '');
      socket.write(lines.join('\r\n'));

      let buf = Buffer.alloc(0);
      const onData = (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) {
          if (buf.length > 16384) {
            socket.off('data', onData);
            finish(new Error('Proxy CONNECT response too large'));
          }
          return;
        }
        socket.off('data', onData);
        const headerStr = buf.subarray(0, idx).toString('latin1');
        const statusLine = headerStr.split('\r\n')[0] || '';
        const m = /^HTTP\/\d\.\d\s+(\d{3})/.exec(statusLine);
        const code = m ? Number.parseInt(m[1], 10) : 0;
        if (code !== 200) {
          finish(new Error(`Proxy CONNECT failed (${statusLine || 'unknown'})`));
          return;
        }
        const extra = buf.subarray(idx + 4);
        if (extra.length > 0) socket.unshift(extra);
        finish(null, socket);
      };
      socket.on('data', onData);
    });
  });
}

function connectSocks5Tunnel(proxy, targetHost, targetPort, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: proxy.host, port: proxy.port });
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) {
        socket.destroy();
        reject(err);
      } else {
        resolve(val);
      }
    };
    const timer = setTimeout(() => finish(new Error(`SOCKS5 timeout (${proxy.host}:${proxy.port})`)), timeoutMs);
    socket.on('error', (err) => finish(err));

    const readExact = (n) =>
      new Promise((res, rej) => {
        let acc = Buffer.alloc(0);
        const onData = (chunk) => {
          acc = Buffer.concat([acc, chunk]);
          if (acc.length >= n) {
            socket.off('data', onData);
            socket.off('close', onClose);
            const extra = acc.subarray(n);
            if (extra.length > 0) socket.unshift(extra);
            res(acc.subarray(0, n));
          }
        };
        const onClose = () => rej(new Error('SOCKS5 socket closed unexpectedly'));
        socket.on('data', onData);
        socket.once('close', onClose);
      });

    socket.once('connect', async () => {
      try {
        const hasAuth = Boolean(proxy.username || proxy.password);
        socket.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
        const greeting = await readExact(2);
        if (greeting[0] !== 0x05) throw new Error('Invalid SOCKS5 version');
        if (greeting[1] === 0x02) {
          const uBuf = Buffer.from(proxy.username, 'utf8');
          const pBuf = Buffer.from(proxy.password, 'utf8');
          socket.write(Buffer.concat([Buffer.from([0x01, uBuf.length]), uBuf, Buffer.from([pBuf.length]), pBuf]));
          const authRsp = await readExact(2);
          if (authRsp[1] !== 0x00) throw new Error('SOCKS5 authentication failed');
        } else if (greeting[1] !== 0x00) {
          throw new Error(`SOCKS5 unsupported auth method ${greeting[1]}`);
        }

        const hostBuf = Buffer.from(targetHost, 'utf8');
        const portBuf = Buffer.allocUnsafe(2);
        portBuf.writeUInt16BE(targetPort, 0);
        socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]));

        const rspHead = await readExact(4);
        if (rspHead[1] !== 0x00) throw new Error(`SOCKS5 connect failed (rep=${rspHead[1]})`);
        if (rspHead[3] === 0x01) await readExact(4 + 2);
        else if (rspHead[3] === 0x04) await readExact(16 + 2);
        else if (rspHead[3] === 0x03) {
          const ln = (await readExact(1))[0];
          await readExact(ln + 2);
        }
        finish(null, socket);
      } catch (err) {
        finish(err);
      }
    });
  });
}

async function openProxiedTlsSocket(proxy, targetHost, targetPort, timeoutMs) {
  const rawSock = proxy.protocol.startsWith('socks')
    ? await connectSocks5Tunnel(proxy, targetHost, targetPort, timeoutMs)
    : await connectHttpTunnel(proxy, targetHost, targetPort, timeoutMs);
  return new Promise((resolve, reject) => {
    const tlsSock = tls.connect({ socket: rawSock, servername: targetHost });
    const timer = setTimeout(() => {
      tlsSock.destroy();
      reject(new Error(`TLS handshake timeout via proxy (${targetHost})`));
    }, timeoutMs);
    tlsSock.once('secureConnect', () => {
      clearTimeout(timer);
      resolve(tlsSock);
    });
    tlsSock.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function parseSetCookies(setCookieHeaders) {
  const out = {};
  const arr = Array.isArray(setCookieHeaders) ? setCookieHeaders : setCookieHeaders ? [setCookieHeaders] : [];
  for (const line of arr) {
    const first = String(line || '').split(';')[0] || '';
    const eq = first.indexOf('=');
    if (eq > 0) {
      const k = first.slice(0, eq).trim();
      const v = first.slice(eq + 1).trim();
      if (k) out[k] = v;
    }
  }
  return out;
}

function decompressBody(buf, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  if (!enc || enc === 'identity') return buf;
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(buf);
    if (enc.includes('deflate')) return zlib.inflateSync(buf);
    if (enc.includes('br')) return zlib.brotliDecompressSync(buf);
  } catch {
    // Fallback to raw buffer if server sent mismatched header
  }
  return buf;
}

/**
 * Single HTTP/HTTPS request with optional HTTP CONNECT or SOCKS5 proxy,
 * no automatic redirects, and parsed Set-Cookie map.
 */
export async function httpRequest(
  urlStr,
  { method = 'GET', headers = {}, body = null, timeoutMs = 12000, proxyUrl = null } = {}
) {
  const u = new URL(urlStr);
  const isHttps = u.protocol === 'https:';
  const targetPort = Number.parseInt(u.port, 10) || (isHttps ? 443 : 80);
  const proxy = proxyUrl ? parseProxyUrl(proxyUrl) : null;

  let bodyBuf = null;
  if (body !== null && body !== undefined) {
    bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  }

  const reqHeaders = { ...headers };
  if (bodyBuf && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
    reqHeaders['Content-Length'] = String(bodyBuf.length);
  }

  let customSocket = null;
  if (proxy) {
    if (isHttps) {
      customSocket = await openProxiedTlsSocket(proxy, u.hostname, targetPort, timeoutMs);
    } else if (proxy.protocol.startsWith('socks')) {
      customSocket = await connectSocks5Tunnel(proxy, u.hostname, targetPort, timeoutMs);
    } else {
      customSocket = await connectHttpTunnel(proxy, u.hostname, targetPort, timeoutMs);
    }
  }

  return new Promise((resolve, reject) => {
    const reqOpts = {
      protocol: u.protocol,
      hostname: u.hostname,
      port: targetPort,
      path: `${u.pathname}${u.search}`,
      method,
      headers: reqHeaders,
      timeout: timeoutMs,
      agent: false,
      ...(customSocket ? { createConnection: () => customSocket } : {}),
    };

    const lib = isHttps ? https : http;
    const req = lib.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const rawBuf = Buffer.concat(chunks);
        const contentBuf = decompressBody(rawBuf, res.headers['content-encoding']);
        const text = contentBuf.toString('utf8');
        resolve({
          status: res.statusCode || 0,
          headers: res.headers,
          cookies: parseSetCookies(res.headers['set-cookie']),
          buffer: contentBuf,
          text,
        });
      });
    });

    const timer = setTimeout(() => {
      req.destroy(new Error(`HTTP timeout after ${timeoutMs}ms (${u.hostname}${u.pathname})`));
    }, timeoutMs);

    req.on('close', () => clearTimeout(timer));
    req.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}
