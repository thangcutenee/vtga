import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import {
  DEFAULT_LOBBY_HOST,
  DEFAULT_LOBBY_PORT,
  DEFAULT_LOGIC_WORLD_ID,
  DEFAULT_TDIR_DIR_HOST,
  DEFAULT_TDIR_DIR_PORT,
  DEFAULT_TDIR_HOST,
  DEFAULT_TDIR_PORT,
  GCLOUD_GAME_ID,
  GCLOUD_GAME_KEY,
} from './config.js';
import { lz4BlockDecompress, taesDecrypt, taesEncrypt } from './crypto.js';

const KEY_MARKER = Buffer.from([0x11, 0x10, 0x25, 0x00, 0x00, 0x00, 0x10]);

// Cache resolved VN lobby zone for 5 minutes across concurrent requests
let cachedLobbyZone = null;
let cachedLobbyZoneAt = 0;
const LOBBY_CACHE_TTL_MS = 5 * 60 * 1000;

function uvarint(val) {
  let v = BigInt(val) & 0xffffffffffffffffn;
  const out = [];
  while (true) {
    const b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) {
      out.push(b | 0x80);
    } else {
      out.push(b);
      break;
    }
  }
  return Buffer.from(out);
}

function svarint32(val) {
  const v = BigInt(val | 0);
  const zz = ((v << 1n) ^ (v >> 31n)) & 0xffffffffn;
  return uvarint(zz);
}

function svarint64(val) {
  const v = BigInt(val);
  const zz = ((v << 1n) ^ (v >> 63n)) & 0xffffffffffffffffn;
  return uvarint(zz);
}

function tag(fid, wt) {
  return uvarint((BigInt(fid) << 4n) | BigInt(wt));
}

function wrapTlvStruct(body, magic = 0xaa) {
  const hdr = Buffer.allocUnsafe(5);
  hdr.writeUInt8(magic, 0);
  hdr.writeUInt32BE(5 + body.length, 1);
  return Buffer.concat([hdr, body]);
}

function wrapNested(body) {
  const len = Buffer.allocUnsafe(4);
  len.writeUInt32BE(body.length, 0);
  return Buffer.concat([len, body]);
}

function readUvarint(buf, pos) {
  let val = 0n;
  let shift = 0n;
  let p = pos;
  while (p < buf.length && shift < 63n) {
    const b = buf[p++];
    val |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [Number(val), p];
    shift += 7n;
  }
  return [Number(val), p];
}

function tlvExtract(buf, end = null, depth = 0) {
  let wCmd = 0;
  let srvTs = 0;
  let bodyLen = 0;
  let pos = 0;
  let limit = end === null ? buf.length : end;
  if (depth === 0 && buf.length >= 5 && (buf[0] === 0xaa || buf[0] === 0x99)) {
    const total = buf.readUInt32BE(1);
    pos = 5;
    limit = Math.min(buf.length, total);
  }
  while (pos < limit) {
    let tVal;
    [tVal, pos] = readUvarint(buf, pos);
    const fid = tVal >> 4;
    const wt = tVal & 0x0f;
    if (wt === 0) {
      let v;
      [v, pos] = readUvarint(buf, pos);
      if (depth === 1) {
        if (fid === 4) wCmd = v;
        else if (fid === 5) srvTs = v;
        else if (fid === 9) bodyLen = v;
      }
    } else if (wt === 1) {
      pos += 1;
    } else if (wt === 5 && pos + 4 <= limit) {
      const ln = buf.readUInt32BE(pos);
      pos += 4;
      const sub = buf.subarray(pos, pos + ln);
      pos += ln;
      if (depth === 0 && fid === 1 && ln >= 2) {
        const subRes = tlvExtract(sub, ln, depth + 1);
        wCmd = wCmd || subRes.wCmd;
        srvTs = srvTs || subRes.srvTs;
        bodyLen = bodyLen || subRes.bodyLen;
      }
    } else {
      break;
    }
  }
  return { wCmd, srvTs, bodyLen };
}

function splitCfFrames(buf) {
  const frames = [];
  let pos = 0;
  while (pos < buf.length) {
    const start = pos;
    if (pos + 2 <= buf.length && buf[pos] === 0x43 && buf[pos + 1] === 0x66) {
      pos += 2;
    }
    if (pos + 5 > buf.length || (buf[pos] !== 0xaa && buf[pos] !== 0x99)) {
      pos = start;
      break;
    }
    const htot = buf.readUInt32BE(pos + 1);
    if (htot < 5 || pos + htot > buf.length) {
      pos = start;
      break;
    }
    const head = buf.subarray(pos, pos + htot);
    const { wCmd, srvTs, bodyLen } = tlvExtract(head);
    if (pos + htot + bodyLen > buf.length) {
      pos = start;
      break;
    }
    const body = Buffer.from(buf.subarray(pos + htot, pos + htot + bodyLen));
    frames.push({ wCmd, srvTs, body });
    pos += htot + bodyLen;
  }
  return { frames, remaining: Buffer.from(buf.subarray(pos)) };
}

function thriftSkip(buf, pos, ttype) {
  if (ttype === 2 || ttype === 3) return pos + 1;
  if (ttype === 6) return pos + 2;
  if (ttype === 4 || ttype === 10) return pos + 8;
  if (ttype === 8) return pos + 4;
  if (ttype === 11) {
    const ln = buf.readUInt32BE(pos);
    return pos + 4 + ln;
  }
  if (ttype === 12) {
    let p = pos;
    while (p < buf.length) {
      const st = buf[p++];
      if (st === 0) break;
      p += 2;
      p = thriftSkip(buf, p, st);
    }
    return p;
  }
  if (ttype === 14 || ttype === 15) {
    const et = buf[pos];
    const cnt = buf.readUInt32BE(pos + 1);
    let p = pos + 5;
    for (let i = 0; i < cnt; i++) {
      p = thriftSkip(buf, p, et);
    }
    return p;
  }
  throw new Error(`Unsupported Thrift type=${ttype}`);
}

function extractUtf8Runs(chunk) {
  // Match printable ASCII & valid UTF-8 runs >= 3 chars
  const out = [];
  let i = 0;
  const n = chunk.length;
  let runStart = -1;
  let charCount = 0;
  const flush = (end) => {
    if (runStart !== -1 && charCount >= 3) {
      out.push(chunk.subarray(runStart, end).toString('utf8'));
    }
    runStart = -1;
    charCount = 0;
  };
  while (i < n) {
    const b = chunk[i];
    let step = 0;
    if (b >= 0x20 && b <= 0x7e) {
      step = 1;
    } else if (b >= 0xc2 && b <= 0xdf && i + 1 < n && (chunk[i + 1] & 0xc0) === 0x80) {
      step = 2;
    } else if (
      b >= 0xe0 &&
      b <= 0xef &&
      i + 2 < n &&
      (chunk[i + 1] & 0xc0) === 0x80 &&
      (chunk[i + 2] & 0xc0) === 0x80
    ) {
      step = 3;
    } else if (
      b >= 0xf0 &&
      b <= 0xf4 &&
      i + 3 < n &&
      (chunk[i + 1] & 0xc0) === 0x80 &&
      (chunk[i + 2] & 0xc0) === 0x80 &&
      (chunk[i + 3] & 0xc0) === 0x80
    ) {
      step = 4;
    }
    if (step > 0) {
      if (runStart === -1) runStart = i;
      charCount++;
      i += step;
    } else {
      flush(i);
      i += 1;
    }
  }
  flush(n);
  return out;
}

function parseSingleTreeBlob(blob) {
  const chunks = [];
  let pos = 0;
  while (pos + 5 <= blob.length) {
    if (blob[pos] === 0xaa) {
      const nodeLen = blob.readUInt32BE(pos + 1);
      if (nodeLen >= 5 && pos + nodeLen <= blob.length) {
        chunks.push(blob.subarray(pos, pos + nodeLen));
        pos += nodeLen;
        continue;
      }
    }
    pos += 1;
  }
  if (chunks.length === 0) chunks.push(blob);

  const entries = [];
  for (const chunk of chunks) {
    const strs = extractUtf8Runs(chunk);
    let attr = '';
    let endpoint = '';
    let label = '';
    for (const rawS of strs) {
      const s =
        (rawS.includes('LogicWorldID:') || rawS.includes(':')) && (rawS.endsWith('c') || rawS.endsWith('S'))
          ? rawS.slice(0, -1)
          : rawS;
      if (s.includes('LogicWorldID:')) {
        attr = s;
      } else if (/^[a-zA-Z0-9.-]+:\d{2,5};?$/.test(s)) {
        endpoint = s.replace(/;$/, '');
      } else if (!s.startsWith('#') && /[a-zA-Z\u00C0-\u1EF9]/.test(s) && !s.includes('C@U')) {
        const clean = s.trim();
        if (clean.length >= 3) label = clean;
      }
    }
    if (!endpoint) {
      const mEp = /([a-zA-Z0-9.-]+):(\d{2,5})/.exec(strs.join(' '));
      if (mEp) endpoint = `${mEp[1]}:${mEp[2]}`;
    }
    if (attr && endpoint) {
      const [host, portS] = endpoint.split(':', 2);
      const mWid = /LogicWorldID:(\d+)/.exec(attr);
      const mSvr = /SvrType:([^;]+)/.exec(attr);
      const mIsp = /ISPChoose:\d+\$([0-9.]+)/.exec(attr);
      const mVer = /CheckSvrVersion:([^;]+)/.exec(attr);
      entries.push({
        name: label || `world_${mWid ? mWid[1] : '0'}`,
        worldId: mWid ? Number.parseInt(mWid[1], 10) : 0,
        svrType: mSvr ? mSvr[1] : '',
        host,
        port: Number.parseInt(portS, 10),
        ispIp: mIsp ? mIsp[1] : '',
        checkSvrVersion: mVer ? mVer[1] : '',
        attr,
      });
    }
  }
  return entries;
}

export function parseDirtreeResult(payload) {
  let dec = payload;
  if (
    payload.length >= 4 &&
    payload.readUInt32BE(0) !== 0x21 &&
    payload.includes(Buffer.from('DirService:get_server_dirtree_all', 'ascii'))
  ) {
    dec = lz4BlockDecompress(payload, 256 * 1024);
  }
  const nlen = dec.readUInt32BE(0);
  let pos = 4 + nlen + 5;
  while (pos < dec.length && dec[pos] === 0) pos++;
  if (pos >= dec.length || dec[pos] !== 12) {
    throw new Error('Unexpected DirTreeResult outer Thrift framing');
  }
  pos += 3;
  const zones = [];
  while (pos < dec.length) {
    const t = dec[pos++];
    if (t === 0) break;
    const fid = dec.readInt16BE(pos);
    pos += 2;
    if (t === 15 && fid === 3) {
      const cnt = dec.readUInt32BE(pos + 1);
      pos += 5;
      for (let i = 0; i < cnt; i++) {
        let tb = Buffer.alloc(0);
        while (pos < dec.length) {
          const st = dec[pos++];
          if (st === 0) break;
          const sfid = dec.readInt16BE(pos);
          pos += 2;
          if (st === 11) {
            const ln = dec.readUInt32BE(pos);
            pos += 4;
            if (sfid === 2) tb = dec.subarray(pos, pos + ln);
            pos += ln;
          } else {
            pos = thriftSkip(dec, pos, st);
          }
        }
        if (tb.length > 0) zones.push(...parseSingleTreeBlob(tb));
      }
    } else {
      pos = thriftSkip(dec, pos, t);
    }
  }
  return zones;
}

export function parseQueryAddrInfo(payload) {
  const nlen = payload.readUInt32BE(0);
  let pos = 4 + nlen + 5;
  while (pos < payload.length && payload[pos] === 0) pos++;
  if (pos >= payload.length || payload[pos] !== 12) return [];
  pos += 3;
  const addrs = [];
  while (pos < payload.length) {
    const t = payload[pos++];
    if (t === 0) break;
    const fid = payload.readInt16BE(pos);
    pos += 2;
    if (t === 15 && fid === 3) {
      const cnt = payload.readUInt32BE(pos + 1);
      pos += 5;
      for (let i = 0; i < cnt; i++) {
        let h = '';
        let p = 0;
        while (pos < payload.length) {
          const st = payload[pos++];
          if (st === 0) break;
          const sfid = payload.readInt16BE(pos);
          pos += 2;
          if (st === 11 && sfid === 1) {
            const ln = payload.readUInt32BE(pos);
            pos += 4;
            h = payload.subarray(pos, pos + ln).toString('utf8');
            pos += ln;
          } else if (st === 8 && sfid === 2) {
            p = payload.readInt32BE(pos);
            pos += 4;
          } else {
            pos = thriftSkip(payload, pos, st);
          }
        }
        if (h && p) addrs.push([h, p]);
      }
    } else {
      pos = thriftSkip(payload, pos, t);
    }
  }
  return addrs;
}

function packCfHead(wCmd, seq, extTlv, bodyLen = 0) {
  const bb = Buffer.concat([
    tag(1, 0),
    uvarint(0x4366),
    tag(2, 0),
    uvarint(0),
    tag(3, 0),
    uvarint(1),
    tag(4, 0),
    uvarint(wCmd),
    tag(5, 0),
    uvarint(0),
    tag(6, 1),
    Buffer.from([0x00]),
    tag(7, 0),
    uvarint(seq),
    tag(8, 0),
    uvarint(0),
    tag(9, 0),
    uvarint(bodyLen),
  ]);
  return Buffer.concat([
    Buffer.from('Cf', 'ascii'),
    wrapTlvStruct(Buffer.concat([tag(1, 5), wrapNested(bb), tag(2, 5), wrapNested(extTlv)])),
  ]);
}

function buildSyn(route, svcId, openId, seq = 1) {
  const oid = Buffer.from(openId || 'gcloud-none-0000', 'utf8');
  const acct = Buffer.concat([
    tag(1, 0),
    uvarint(0x1003),
    tag(2, 1),
    Buffer.from([0x03]),
    tag(3, 5),
    wrapNested(Buffer.concat([tag(3, 5), wrapNested(oid)])),
    tag(4, 0),
    uvarint(0),
  ]);
  const uz = Buffer.concat([tag(0, 1), Buffer.from([0x00])]);
  const rFlag = route.length > 0 ? Buffer.from([0x04]) : Buffer.from([0x00]);
  const rInfo =
    route.length > 0 ? Buffer.concat([tag(4, 5), wrapNested(Buffer.concat([tag(1, 5), wrapNested(route)]))]) : uz;
  const syn = Buffer.concat([
    tag(1, 1),
    Buffer.from([0x00]),
    tag(2, 5),
    wrapNested(uz),
    tag(3, 1),
    Buffer.from([0x00]),
    tag(4, 0),
    svarint64(GCLOUD_GAME_ID),
    tag(5, 0),
    svarint32(svcId),
    tag(6, 0),
    svarint32(102),
    tag(7, 5),
    wrapNested(acct),
    tag(8, 1),
    Buffer.from([0x00]),
    tag(10, 1),
    Buffer.from([0x00]),
    tag(12, 1),
    Buffer.from([0x01]),
    tag(13, 1),
    rFlag,
    tag(14, 5),
    wrapNested(rInfo),
  ]);
  return packCfHead(0x1001, seq, Buffer.concat([tag(0x1001, 5), wrapNested(syn)]), 0);
}

function rpcCall(host, port, { svcId, route, thriftPayload, timeoutMs = 6000 }) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    let settled = false;
    let sessKey = Buffer.alloc(0);
    let srvTs = 0;
    let stage = 'syn';
    let rxBuf = Buffer.alloc(0);

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (sessKey.length === 16 && !sock.destroyed) {
        try {
          const cstopPt = wrapTlvStruct(
            Buffer.concat([tag(0x5001, 5), wrapNested(Buffer.concat([tag(1, 0), uvarint(0)]))])
          );
          const encCstop = taesEncrypt(cstopPt, sessKey);
          sock.write(
            Buffer.concat([
              packCfHead(0x5001, 4, Buffer.concat([tag(0x5001, 1), Buffer.from([0x00])]), encCstop.length),
              encCstop,
            ])
          );
        } catch {
          // ignore
        }
      }
      sock.destroy();
      if (err) reject(err);
      else resolve(val);
    };

    const timer = setTimeout(() => finish(new Error(`GCloud TDir RPC timed out on ${host}:${port}`)), timeoutMs);
    sock.on('error', (err) => finish(err));
    sock.on('close', () => finish(new Error(`GCloud TDir connection closed on ${host}:${port}`)));

    sock.once('connect', () => {
      sock.write(buildSyn(route, svcId, 'gcloud-none-0000', 1));
    });

    sock.on('data', (chunk) => {
      try {
        rxBuf = Buffer.concat([rxBuf, chunk]);
        if (stage === 'syn') {
          const kidx = rxBuf.indexOf(KEY_MARKER);
          if (kidx === -1 || kidx + 23 > rxBuf.length) return;
          sessKey = Buffer.from(rxBuf.subarray(kidx + 7, kidx + 23));
          const { frames, remaining } = splitCfFrames(rxBuf);
          rxBuf = remaining;
          for (const fr of frames) {
            if (fr.srvTs) srvTs = fr.srvTs;
          }
          stage = 'data';

          const ts = srvTs || Math.floor(Date.now() / 1000);
          const sha1Hex = Buffer.from(
            crypto.createHash('sha1').update(`${GCLOUD_GAME_ID}HA${GCLOUD_GAME_KEY}HA${ts}`, 'ascii').digest('hex'),
            'ascii'
          );
          const o2 = Buffer.concat([
            tag(1, 5),
            wrapNested(Buffer.alloc(0)),
            tag(2, 5),
            wrapNested(Buffer.alloc(0)),
          ]);
          const ac = Buffer.concat([
            tag(1, 0),
            uvarint(0),
            tag(2, 5),
            wrapNested(sha1Hex),
            tag(4, 0),
            uvarint(ts),
            tag(5, 5),
            wrapNested(Buffer.alloc(0)),
            tag(6, 5),
            wrapNested(o2),
          ]);
          const encAuth = taesEncrypt(wrapTlvStruct(Buffer.concat([tag(0x2001, 5), wrapNested(ac)])), sessKey);
          sock.write(
            Buffer.concat([
              packCfHead(0x2001, 2, Buffer.concat([tag(0x2001, 1), Buffer.from([0x00])]), encAuth.length),
              encAuth,
            ])
          );

          const encData = taesEncrypt(thriftPayload, sessKey);
          const rInfo =
            route.length > 0
              ? Buffer.concat([tag(4, 5), wrapNested(Buffer.concat([tag(1, 5), wrapNested(route)]))])
              : Buffer.concat([tag(0, 1), Buffer.from([0x00])]);
          const dh = Buffer.concat([
            tag(1, 1),
            Buffer.from([0x00]),
            tag(2, 1),
            Buffer.from([0x00]),
            tag(3, 1),
            route.length > 0 ? Buffer.from([0x04]) : Buffer.from([0x00]),
            tag(4, 5),
            wrapNested(rInfo),
          ]);
          sock.write(
            Buffer.concat([
              packCfHead(0x4013, 3, Buffer.concat([tag(0x4013, 5), wrapNested(dh)]), encData.length),
              encData,
            ])
          );
        }

        if (stage === 'data') {
          const { frames, remaining } = splitCfFrames(rxBuf);
          rxBuf = remaining;
          for (const fr of frames) {
            if (fr.wCmd === 0x4013 && fr.body.length > 0) {
              const dec = taesDecrypt(fr.body, sessKey);
              finish(null, dec);
              return;
            }
            if (fr.wCmd === 0x5002) {
              finish(new Error(`GCloud TDir server stopped stream (SSTOP) at ${host}:${port}`));
              return;
            }
          }
        }
      } catch (err) {
        finish(err);
      }
    });
  });
}

function packTstring(fid, s) {
  const b = Buffer.from(String(s), 'utf8');
  const hdr = Buffer.allocUnsafe(7);
  hdr.writeUInt8(0x0b, 0);
  hdr.writeInt16BE(fid, 1);
  hdr.writeUInt32BE(b.length, 3);
  return Buffer.concat([hdr, b]);
}

function packTi64(fid, v) {
  const buf = Buffer.allocUnsafe(11);
  buf.writeUInt8(0x0a, 0);
  buf.writeInt16BE(fid, 1);
  buf.writeBigInt64BE(BigInt(v), 3);
  return buf;
}

export async function queryAddrInfo(
  tdirHost = DEFAULT_TDIR_HOST,
  tdirPort = DEFAULT_TDIR_PORT,
  { serviceId = 4, tagName = 'dir', timeoutMs = 6000 } = {}
) {
  const m = Buffer.from('QueryAddrSvr:QueryAddrInfo', 'ascii');
  const args = Buffer.concat([
    Buffer.from([0x0c, 0x00, 0x01]),
    packTi64(1, GCLOUD_GAME_ID),
    packTi64(2, serviceId),
    packTstring(3, tagName),
    Buffer.from([0x00, 0x00]),
  ]);
  const mLen = Buffer.allocUnsafe(4);
  mLen.writeUInt32BE(m.length, 0);
  const req = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x03]),
    mLen,
    m,
    Buffer.from([0x01, 0x00, 0x00, 0x00, 0x00]),
    args,
  ]);
  const rsp = await rpcCall(tdirHost, tdirPort, {
    svcId: 1,
    route: Buffer.from('QueryAddrSvr', 'ascii'),
    thriftPayload: req,
    timeoutMs,
  });
  return parseQueryAddrInfo(rsp);
}

export async function queryDirtree(
  dirHost = DEFAULT_TDIR_DIR_HOST,
  dirPort = DEFAULT_TDIR_DIR_PORT,
  { openId = '0', timeoutMs = 6000 } = {}
) {
  const m = Buffer.from('DirService:get_server_dirtree_all', 'ascii');
  const i32Buf = Buffer.allocUnsafe(4);
  i32Buf.writeInt32BE(1, 0);
  const args = Buffer.concat([
    packTi64(1, GCLOUD_GAME_ID),
    packTstring(2, openId || '0'),
    Buffer.from([0x08, 0x00, 0x03]),
    i32Buf,
    Buffer.from([0x00]),
  ]);
  const mLen = Buffer.allocUnsafe(4);
  mLen.writeUInt32BE(m.length, 0);
  const req = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x03]),
    mLen,
    m,
    Buffer.from([0x01]),
    Buffer.alloc(8),
    args,
  ]);
  const rsp = await rpcCall(dirHost, dirPort, {
    svcId: 4,
    route: Buffer.from('DirService', 'ascii'),
    thriftPayload: req,
    timeoutMs,
  });
  return parseDirtreeResult(rsp);
}

export async function resolveHostIpv4(host) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return host;
  try {
    const res = await dns.lookup(host, { family: 4 });
    return res?.address || host;
  } catch {
    return host;
  }
}

export async function resolveVnLobbyEndpoint({
  tdirHost = DEFAULT_TDIR_HOST,
  tdirPort = DEFAULT_TDIR_PORT,
  preferredWorldId = DEFAULT_LOGIC_WORLD_ID,
  openId = '0',
  timeoutMs = 8000,
  useCache = true,
} = {}) {
  const now = Date.now();
  if (useCache && cachedLobbyZone && now - cachedLobbyZoneAt < LOBBY_CACHE_TTL_MS) {
    return cachedLobbyZone;
  }

  let addrs = [];
  try {
    addrs = await queryAddrInfo(tdirHost, tdirPort, { timeoutMs: Math.min(5000, timeoutMs) });
  } catch {
    addrs = [];
  }
  if (addrs.length === 0) {
    addrs = [[DEFAULT_TDIR_DIR_HOST, DEFAULT_TDIR_DIR_PORT]];
  }

  let zones = [];
  for (const [h, p] of addrs.slice(0, 3)) {
    try {
      zones = await queryDirtree(h, p, { openId, timeoutMs: Math.min(5000, timeoutMs) });
      if (zones.length > 0) break;
    } catch {
      // try next dir server
    }
  }

  let chosen;
  if (zones.length > 0) {
    chosen =
      zones.find((z) => z.worldId === preferredWorldId) ||
      zones.find((z) => z.svrType === 'common') ||
      zones[0];
  } else {
    chosen = {
      name: `world_${preferredWorldId}`,
      worldId: preferredWorldId,
      svrType: 'common',
      host: DEFAULT_LOBBY_HOST,
      port: DEFAULT_LOBBY_PORT,
    };
  }

  const connectIp = await resolveHostIpv4(chosen.host);
  const checkSvrVersions = [
    ...new Set(zones.map((z) => String(z.checkSvrVersion || '').trim()).filter(Boolean)),
  ];
  const result = {
    host: chosen.host,
    connectIp,
    port: chosen.port || DEFAULT_LOBBY_PORT,
    worldId: chosen.worldId || preferredWorldId,
    checkSvrVersions,
  };
  if (zones.length > 0) {
    cachedLobbyZone = result;
    cachedLobbyZoneAt = now;
  }
  return result;
}
