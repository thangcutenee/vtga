import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { SHOPEE_CAPTCHA_KEY } from './config.js';

// ---------------------------------------------------------------------------
// Protocol Constants (UnityFramework 1.64.1.1789525)
// ---------------------------------------------------------------------------

export const TGCP_MAGIC = 0x3366;
export const TGCP_DEFAULT_CUTVER = 11;
export const TGCP_DEFAULT_CMD = 12;

export const ENC_NONE = 0;
export const ENC_TEA = 1;
export const ENC_QQ = 2;
export const ENC_TAES = 3;
export const ENC_TAES2 = 4;

export const KEY_NONE = 0;
export const KEY_AUTH = 1;
export const KEY_SERVER = 2;
export const KEY_RAWDH = 3;
export const KEY_ENCDH = 4;

export const HEAD_CMD_SYN = 0x1001;
export const HEAD_CMD_ACK = 0x1002;
export const HEAD_CMD_AUTH_REQ = 0x2001;
export const HEAD_CMD_AUTH_RSP = 0x2002;
export const HEAD_CMD_WAIT = 0x3002;
export const HEAD_CMD_DATA = 0x4013;
export const HEAD_CMD_TRANS_DATA = 0x4023;
export const HEAD_CMD_CSTOP = 0x5001;
export const HEAD_CMD_SSTOP = 0x5002;
export const HEAD_CMD_BINGO = 0x6002;
export const HEAD_CMD_AUTH_REFRESH_REQ = 0x7001;
export const HEAD_CMD_AUTH_REFRESH_NTF = 0x7002;
export const HEAD_CMD_ROUTE_CHANGE = 0x8002;
export const HEAD_CMD_HEARTBEAT = 0x9001;

export const TAES_IV = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
export const TAES_MARKER = Buffer.from('tsf4g', 'ascii');

export const DH_GENERATOR = 2n;
export const DEFAULT_DH_PRIME_HEX =
  'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD1' +
  '29024E088A67CC74020BBEA63B139B22514A08798E3404DD' +
  'EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245' +
  'E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED' +
  'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE65381' +
  'FFFFFFFFFFFFFFFF';

// ---------------------------------------------------------------------------
// TDR Big-Endian Buffer Primitives (TdrWriteBuf / TdrReadBuf)
// ---------------------------------------------------------------------------

export class TdrWriteBuf {
  constructor() {
    this._chunks = [];
    this._len = 0;
  }

  get used() {
    return this._len;
  }

  toBuffer() {
    return Buffer.concat(this._chunks, this._len);
  }

  writeBytes(data) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (buf.length > 0) {
      this._chunks.push(buf);
      this._len += buf.length;
    }
  }

  writeU8(val) {
    const b = Buffer.allocUnsafe(1);
    b.writeUInt8(val & 0xff, 0);
    this.writeBytes(b);
  }

  writeI8(val) {
    const b = Buffer.allocUnsafe(1);
    b.writeInt8(val, 0);
    this.writeBytes(b);
  }

  writeU16(val) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(val & 0xffff, 0);
    this.writeBytes(b);
  }

  writeI16(val) {
    const b = Buffer.allocUnsafe(2);
    b.writeInt16BE(val, 0);
    this.writeBytes(b);
  }

  writeU32(val) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(val >>> 0, 0);
    this.writeBytes(b);
  }

  writeI32(val) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32BE(val | 0, 0);
    this.writeBytes(b);
  }

  writeU64(val) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigUInt64BE(BigInt(val) & 0xffffffffffffffffn, 0);
    this.writeBytes(b);
  }

  writeI64(val) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigInt64BE(BigInt(val), 0);
    this.writeBytes(b);
  }

  writeLen16Bytes(data) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    this.writeU16(buf.length);
    this.writeBytes(buf);
  }

  writeLen32Cstr(text) {
    const strBuf = Buffer.from(String(text ?? ''), 'utf8');
    const raw = Buffer.concat([strBuf, Buffer.from([0])]);
    this.writeU32(raw.length);
    this.writeBytes(raw);
  }
}

export class TdrReadBuf {
  constructor(data) {
    this._buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    this.pos = 0;
  }

  get remaining() {
    return this._buf.length - this.pos;
  }

  _need(n) {
    if (n > this.remaining) {
      throw new RangeError(`TdrReadBuf underflow: need ${n}, left ${this.remaining}`);
    }
  }

  readU8() {
    this._need(1);
    const v = this._buf.readUInt8(this.pos);
    this.pos += 1;
    return v;
  }

  readI8() {
    this._need(1);
    const v = this._buf.readInt8(this.pos);
    this.pos += 1;
    return v;
  }

  readU16() {
    this._need(2);
    const v = this._buf.readUInt16BE(this.pos);
    this.pos += 2;
    return v;
  }

  readI16() {
    this._need(2);
    const v = this._buf.readInt16BE(this.pos);
    this.pos += 2;
    return v;
  }

  readU32() {
    this._need(4);
    const v = this._buf.readUInt32BE(this.pos);
    this.pos += 4;
    return v;
  }

  readI32() {
    this._need(4);
    const v = this._buf.readInt32BE(this.pos);
    this.pos += 4;
    return v;
  }

  readU64BigInt() {
    this._need(8);
    const v = this._buf.readBigUInt64BE(this.pos);
    this.pos += 8;
    return v;
  }

  readI64BigInt() {
    this._need(8);
    const v = this._buf.readBigInt64BE(this.pos);
    this.pos += 8;
    return v;
  }

  readU64() {
    return Number(this.readU64BigInt());
  }

  readI64() {
    return Number(this.readI64BigInt());
  }

  readBytes(n) {
    this._need(n);
    const out = Buffer.from(this._buf.subarray(this.pos, this.pos + n));
    this.pos += n;
    return out;
  }

  readLen8Bytes() {
    return this.readBytes(this.readU8());
  }

  readLen16Bytes() {
    return this.readBytes(this.readU16());
  }

  readLen32Cstr() {
    const n = this.readU32();
    const raw = this.readBytes(n);
    let end = raw.length;
    while (end > 0 && raw[end - 1] === 0) end--;
    return raw.subarray(0, end).toString('utf8');
  }
}

// ---------------------------------------------------------------------------
// TAES v1 & TAES2 Ciphers
// ---------------------------------------------------------------------------

function aesAlgForKey(key, mode) {
  const k = Buffer.isBuffer(key) ? key : Buffer.from(key);
  if (k.length === 16) return `aes-128-${mode}`;
  if (k.length === 24) return `aes-192-${mode}`;
  if (k.length === 32) return `aes-256-${mode}`;
  throw new Error(`AES key must be 16/24/32 bytes, got ${k.length}`);
}

export function taesEncrypt(plaintext, key) {
  const pt = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext);
  const k = Buffer.isBuffer(key) ? key : Buffer.from(key);
  const r = pt.length % 16;
  const padLen = r <= 10 ? 16 - r : 32 - r;
  const randLen = r <= 10 ? 10 - r : 26 - r;
  const padded = Buffer.concat([pt, crypto.randomBytes(randLen), TAES_MARKER, Buffer.from([padLen])]);
  const cipher = crypto.createCipheriv(aesAlgForKey(k, 'cbc'), k, TAES_IV);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]);
}

export function taesDecrypt(ciphertext, key) {
  const ct = Buffer.isBuffer(ciphertext) ? ciphertext : Buffer.from(ciphertext);
  const k = Buffer.isBuffer(key) ? key : Buffer.from(key);
  if (ct.length < 16 || ct.length % 16 !== 0) {
    throw new Error(`Invalid TAES ciphertext length: ${ct.length}`);
  }
  const decipher = crypto.createDecipheriv(aesAlgForKey(k, 'cbc'), k, TAES_IV);
  decipher.setAutoPadding(false);
  const padded = Buffer.concat([decipher.update(ct), decipher.final()]);
  const padLen = padded[padded.length - 1];
  if (padLen < 6 || padLen > 21 || padLen > padded.length) {
    throw new Error(`Invalid TAES pad_len=${padLen}`);
  }
  if (!padded.subarray(padded.length - 6, padded.length - 1).equals(TAES_MARKER)) {
    throw new Error('Invalid TAES tsf4g marker');
  }
  return Buffer.from(padded.subarray(0, padded.length - padLen));
}

function xor16(a, b) {
  const out = Buffer.allocUnsafe(16);
  for (let i = 0; i < 16; i++) out[i] = a[i] ^ b[i];
  return out;
}

export function taes2Encrypt(plaintext, key) {
  const pt = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext);
  const k = Buffer.isBuffer(key) ? key : Buffer.from(key);
  const rem = (pt.length + 10) % 16;
  const padLen = rem !== 0 ? 16 - rem : 0;
  const firstByte = (crypto.randomBytes(1)[0] & 0xf0) | padLen;
  const hdr = Buffer.concat([Buffer.from([firstByte]), crypto.randomBytes(padLen + 2)]);
  const stream = Buffer.concat([hdr, pt, Buffer.alloc(7)]);

  const ecb = crypto.createCipheriv(aesAlgForKey(k, 'ecb'), k, null);
  ecb.setAutoPadding(false);

  const out = Buffer.allocUnsafe(stream.length);
  let prevC = Buffer.alloc(16);
  let prevX = Buffer.alloc(16);
  for (let off = 0; off < stream.length; off += 16) {
    const blk = stream.subarray(off, off + 16);
    const x = xor16(blk, prevC);
    const encX = ecb.update(x);
    const c = xor16(encX, prevX);
    c.copy(out, off);
    prevC = c;
    prevX = x;
  }
  ecb.final();
  return out;
}

export function taes2Decrypt(ciphertext, key) {
  const ct = Buffer.isBuffer(ciphertext) ? ciphertext : Buffer.from(ciphertext);
  const k = Buffer.isBuffer(key) ? key : Buffer.from(key);
  if (ct.length < 16 || ct.length % 16 !== 0) {
    throw new Error(`Invalid TAES2 ciphertext length: ${ct.length}`);
  }
  const ecb = crypto.createDecipheriv(aesAlgForKey(k, 'ecb'), k, null);
  ecb.setAutoPadding(false);

  const plainStream = Buffer.allocUnsafe(ct.length);
  let prevC = Buffer.alloc(16);
  let prevX = Buffer.alloc(16);
  for (let off = 0; off < ct.length; off += 16) {
    const c = ct.subarray(off, off + 16);
    const x = ecb.update(xor16(c, prevX));
    const blk = xor16(x, prevC);
    blk.copy(plainStream, off);
    prevC = c;
    prevX = x;
  }
  ecb.final();

  const padLen = plainStream[0] & 0x0f;
  const start = 1 + padLen + 2;
  const end = plainStream.length - 7;
  if (end < start) {
    throw new Error(`Invalid TAES2 payload bounds start=${start} end=${end}`);
  }
  for (let i = end; i < plainStream.length; i++) {
    if (plainStream[i] !== 0) throw new Error('Invalid TAES2 7-byte zero trailer');
  }
  return Buffer.from(plainStream.subarray(start, end));
}

// ---------------------------------------------------------------------------
// Diffie-Hellman Helper (KeyMaking.RawDH = 3, g = 2, MD5 -> 16B AES key)
// ---------------------------------------------------------------------------

function modPow(base, exp, mod) {
  let result = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return result;
}

function bigIntToBeBytes(val, byteLen = null) {
  let hex = val.toString(16);
  if (hex.length % 2 !== 0) hex = '0' + hex;
  let buf = Buffer.from(hex, 'hex');
  if (byteLen !== null) {
    if (buf.length < byteLen) {
      buf = Buffer.concat([Buffer.alloc(byteLen - buf.length), buf]);
    } else if (buf.length > byteLen) {
      buf = buf.subarray(buf.length - byteLen);
    }
  }
  return buf;
}

function beBytesToBigInt(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length === 0) return 0n;
  return BigInt('0x' + b.toString('hex'));
}

export function dhGenerateKeypair(primeHex = DEFAULT_DH_PRIME_HEX) {
  const p = BigInt('0x' + primeHex);
  const byteLen = Math.ceil(primeHex.length / 2);
  const priv = (beBytesToBigInt(crypto.randomBytes(byteLen)) % (p - 3n)) + 2n;
  const pub = modPow(DH_GENERATOR, priv, p);
  return { prime: p, priv, pubBytes: bigIntToBeBytes(pub, byteLen) };
}

export function dhComputeAesKey(peerPubBytes, priv, prime) {
  const peerPub = beBytesToBigInt(peerPubBytes);
  const shared = modPow(peerPub, priv, prime);
  const sharedBytes = bigIntToBeBytes(shared);
  return crypto.createHash('md5').update(sharedBytes).digest();
}

// ---------------------------------------------------------------------------
// TGCP Wire Frames
// ---------------------------------------------------------------------------

export function packSmallAccount(openId, wType = 0, idType = 3) {
  const w = new TdrWriteBuf();
  w.writeU16(wType);
  w.writeU8(idType);
  if (idType === 1) {
    w.writeU32(Number(openId));
  } else if (idType === 2) {
    w.writeU64(BigInt(openId));
  } else if (idType === 3) {
    w.writeLen32Cstr(openId);
  }
  return w.toBuffer();
}

export function packTgcpFrame({
  wHeadCmd,
  seq,
  extHead = Buffer.alloc(0),
  body = Buffer.alloc(0),
  bFlags = 0,
  cutVer = TGCP_DEFAULT_CUTVER,
  wCmd = TGCP_DEFAULT_CMD,
}) {
  const extBuf = Buffer.isBuffer(extHead) ? extHead : Buffer.from(extHead);
  const bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const headLen = 21 + extBuf.length;
  const w = new TdrWriteBuf();
  w.writeU16(TGCP_MAGIC);
  w.writeU16(cutVer);
  w.writeU16(wCmd);
  w.writeU16(wHeadCmd);
  w.writeU8(bFlags);
  w.writeU32(seq);
  w.writeU32(headLen);
  w.writeU32(bodyBuf.length);
  w.writeBytes(extBuf);
  w.writeBytes(bodyBuf);
  return w.toBuffer();
}

export function packSynFrame({
  seq,
  openId,
  encMethod = ENC_TAES,
  keyMode = KEY_SERVER,
  authType = 10000,
  appId = 0,
  dhPub = Buffer.alloc(0),
  clientType = 0,
  language = 0,
  accountVer = 102,
  accountWType = 0x8031,
  bReserve = 3,
  cutVer = TGCP_DEFAULT_CUTVER,
  wCmd = TGCP_DEFAULT_CMD,
  extBytes = Buffer.alloc(0),
}) {
  const ext = new TdrWriteBuf();
  ext.writeU8(keyMode);
  if (keyMode === KEY_RAWDH) {
    ext.writeU16(dhPub.length);
    ext.writeBytes(dhPub);
    ext.writeBytes(Buffer.alloc(64));
  }
  ext.writeU8(encMethod);
  ext.writeU32(authType);
  ext.writeI32(accountVer);
  ext.writeBytes(packSmallAccount(openId, accountWType, 3));
  if (cutVer >= 4) {
    ext.writeU32(appId);
    ext.writeU32(language);
  }
  ext.writeU8(0); // bIsRelay
  ext.writeU8(0); // bHasAuth
  if (cutVer >= 5) {
    ext.writeU8(bReserve & 0xff);
  }
  if (cutVer >= 9) {
    ext.writeU8(0); // bRouteFlag
  }
  if (cutVer >= 5) {
    ext.writeU32(clientType);
  }
  if (cutVer >= 11) {
    if (extBytes.length > 64) {
      throw new Error('TGCPSynHead extBytes must be <= 64 bytes');
    }
    ext.writeU16(extBytes.length);
    ext.writeBytes(extBytes);
  }
  return packTgcpFrame({
    wHeadCmd: HEAD_CMD_SYN,
    seq,
    extHead: ext.toBuffer(),
    body: Buffer.alloc(0),
    bFlags: 0,
    cutVer,
    wCmd,
  });
}

export function packO2UnifiedAuth(accessToken) {
  const w = new TdrWriteBuf();
  const atkBytes = Buffer.from(String(accessToken || ''), 'utf8');
  if (atkBytes.length > 0) {
    w.writeU8(1);
    w.writeU16(atkBytes.length);
    w.writeBytes(atkBytes);
    w.writeU32(0); // dwExpire
    w.writeU32(0); // dwRes
    w.writeU64(0n); // ullExt
  } else {
    w.writeU8(0);
  }
  w.writeU8(0); // bHasRefreshToken
  w.writeU8(0); // bHasExtInfo
  w.writeU8(0); // bHasChannelExt
  return w.toBuffer();
}

export function packAuthReqFrame({
  seq,
  appIdStr,
  accessToken,
  sessionKey,
  encMethod = ENC_TAES,
  wAuthType = 0xffff,
  cutVer = 8,
  wCmd = 8,
}) {
  const w = new TdrWriteBuf();
  w.writeU16(wAuthType & 0xffff);
  const appBytes = Buffer.from(String(appIdStr || ''), 'ascii');
  w.writeU16(appBytes.length);
  w.writeBytes(appBytes);
  const unified = packO2UnifiedAuth(accessToken);
  w.writeU16(unified.length);
  w.writeBytes(unified);
  if (cutVer >= 11) {
    w.writeU16(0);
  }
  const pt = w.toBuffer();
  let body = pt;
  if (sessionKey && encMethod === ENC_TAES) {
    body = taesEncrypt(pt, sessionKey);
  } else if (sessionKey && encMethod === ENC_TAES2) {
    body = taes2Encrypt(pt, sessionKey);
  }
  return packTgcpFrame({
    wHeadCmd: HEAD_CMD_AUTH_REQ,
    seq,
    body,
    bFlags: 0,
    cutVer,
    wCmd,
  });
}

export function packDataHead(compressFlag = 0, allowLost = 0, routeFlag = 0, cutVer = TGCP_DEFAULT_CUTVER) {
  const w = new TdrWriteBuf();
  w.writeU8(compressFlag);
  if (cutVer >= 9) {
    w.writeU8(allowLost);
    w.writeU8(routeFlag);
  }
  if (cutVer >= 10) {
    w.writeU8(0);
  }
  return w.toBuffer();
}

export function packEncryptedDataFrame({
  seq,
  payload,
  sessionKey,
  encMethod = ENC_TAES,
  cutVer = TGCP_DEFAULT_CUTVER,
  wCmd = TGCP_DEFAULT_CMD,
}) {
  const payBuf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  let pt = payBuf;
  if (sessionKey && cutVer === 8) {
    const seqBuf = Buffer.allocUnsafe(4);
    seqBuf.writeUInt32BE(seq >>> 0, 0);
    pt = Buffer.concat([seqBuf, payBuf]);
  }
  let wireBody = pt;
  if (sessionKey && encMethod === ENC_TAES) {
    wireBody = taesEncrypt(pt, sessionKey);
  } else if (sessionKey && encMethod === ENC_TAES2) {
    wireBody = taes2Encrypt(pt, sessionKey);
  }
  return packTgcpFrame({
    wHeadCmd: HEAD_CMD_DATA,
    seq,
    extHead: packDataHead(0, 0, 0, cutVer),
    body: wireBody,
    bFlags: 0,
    cutVer,
    wCmd,
  });
}

export function packHeartbeatFrame(seq, cutVer = TGCP_DEFAULT_CUTVER, wCmd = TGCP_DEFAULT_CMD) {
  return packTgcpFrame({
    wHeadCmd: HEAD_CMD_HEARTBEAT,
    seq,
    extHead: Buffer.alloc(0),
    body: Buffer.alloc(0),
    cutVer,
    wCmd,
  });
}

export function splitTgcpStream(buffer) {
  const frames = [];
  let pos = 0;
  const total = buffer.length;
  while (total - pos >= 21) {
    const magic = buffer.readUInt16BE(pos);
    if (magic !== TGCP_MAGIC) {
      throw new Error(`Bad TGCP magic 0x${magic.toString(16)} at offset ${pos}`);
    }
    const headLen = buffer.readUInt32BE(pos + 13);
    const bodyLen = buffer.readUInt32BE(pos + 17);
    const frameLen = headLen + bodyLen;
    if (frameLen < 21) {
      throw new Error(`Corrupt TGCP frame_len=${frameLen}`);
    }
    if (pos + frameLen > total) {
      break;
    }
    frames.push(Buffer.from(buffer.subarray(pos, pos + frameLen)));
    pos += frameLen;
  }
  return { frames, remaining: Buffer.from(buffer.subarray(pos)) };
}

export function unpackTgcpFrame(raw, { sessionKey = null, encMethod = ENC_TAES } = {}) {
  if (raw.length < 21) {
    throw new Error(`Short TGCP frame (${raw.length}B)`);
  }
  const r = new TdrReadBuf(raw);
  const magic = r.readU16();
  if (magic !== TGCP_MAGIC) {
    throw new Error(`Unexpected TGCP magic 0x${magic.toString(16)}`);
  }
  const wVersion = r.readU16();
  const wCmd = r.readU16();
  const wHeadCmd = r.readU16();
  const bFlags = r.readU8();
  const iSeq = r.readU32();
  const iHeadLen = r.readU32();
  const iBodyLen = r.readU32();
  const extHead = Buffer.from(raw.subarray(21, iHeadLen));
  let body = Buffer.from(raw.subarray(iHeadLen, iHeadLen + iBodyLen));

  const shouldDecrypt =
    bFlags !== 0 ||
    ((wHeadCmd === HEAD_CMD_DATA || wHeadCmd === HEAD_CMD_TRANS_DATA || wHeadCmd === HEAD_CMD_AUTH_RSP) &&
      sessionKey !== null &&
      body.length >= 16 &&
      body.length % 16 === 0);

  if (
    shouldDecrypt &&
    sessionKey &&
    (encMethod === ENC_TAES || encMethod === ENC_TAES2) &&
    wHeadCmd !== HEAD_CMD_SYN &&
    wHeadCmd !== HEAD_CMD_ACK
  ) {
    try {
      body = encMethod === ENC_TAES ? taesDecrypt(body, sessionKey) : taes2Decrypt(body, sessionKey);
    } catch (err) {
      if (bFlags !== 0 || wHeadCmd !== HEAD_CMD_AUTH_RSP) {
        throw err;
      }
    }
  }

  const frame = {
    wHeadCmd,
    wCmd,
    wVersion,
    bFlags,
    iSeq,
    body,
    extHead,
    ackInfo: null,
    bingoInfo: null,
  };

  if (wHeadCmd === HEAD_CMD_ACK && extHead.length >= 1) {
    const er = new TdrReadBuf(extHead);
    const keyMode = er.readU8();
    let sKey = Buffer.alloc(0);
    let dhPub = Buffer.alloc(0);
    if (keyMode === KEY_SERVER && er.remaining >= 1) {
      sKey = er.readLen8Bytes();
    } else if (keyMode === KEY_RAWDH && er.remaining >= 2) {
      dhPub = er.readLen16Bytes();
    }
    const reserve = er.remaining >= 1 ? er.readU8() : 0;
    const maxLen = er.remaining >= 4 ? er.readU32() : 1024;
    const reserved2 = er.remaining >= 4 ? er.readU32() : 0;
    frame.ackInfo = {
      keyMode,
      sessionKey: sKey,
      peerDhPub: dhPub,
      reserve,
      maxLen,
      reserved2,
      hasAuthRsp: 0,
    };
  } else if (wHeadCmd === HEAD_CMD_BINGO && body.length >= 28) {
    const br = new TdrReadBuf(body);
    const uin = br.readU32();
    const relayKey = br.readBytes(16);
    const svrId = br.readU64BigInt();
    const reserve = br.remaining >= 1 ? br.readU8() : 0;
    const maxLen = br.remaining >= 4 ? br.readU32() : 1024;
    frame.bingoInfo = { uin, relayKey, svrId, reserve, maxLen };
  }

  return frame;
}

// ---------------------------------------------------------------------------
// LZ4 Raw Block Decompressor & CSPkg Framing
// ---------------------------------------------------------------------------

export function lz4BlockDecompress(src, maxOut = 4 * 1024 * 1024) {
  const buf = Buffer.isBuffer(src) ? src : Buffer.from(src);
  const out = [];
  let pos = 0;
  const n = buf.length;
  while (pos < n) {
    const token = buf[pos++];
    let litLen = token >> 4;
    if (litLen === 15) {
      while (pos < n) {
        const b = buf[pos++];
        litLen += b;
        if (b !== 255) break;
      }
    }
    if (pos + litLen > n) throw new Error('LZ4 literal overflow');
    for (let i = 0; i < litLen; i++) out.push(buf[pos + i]);
    pos += litLen;
    if (pos >= n) break;
    if (pos + 2 > n) throw new Error('LZ4 offset underflow');
    const offset = buf[pos] | (buf[pos + 1] << 8);
    pos += 2;
    if (offset <= 0 || offset > out.length) {
      throw new Error(`LZ4 invalid match offset=${offset} out=${out.length}`);
    }
    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      while (pos < n) {
        const b = buf[pos++];
        matchLen += b;
        if (b !== 255) break;
      }
    }
    if (out.length + matchLen > maxOut) throw new Error('LZ4 output exceeded limit');
    const start = out.length - offset;
    for (let i = 0; i < matchLen; i++) {
      out.push(out[start + i]);
    }
  }
  return Buffer.from(out);
}

export function packCspkg(dwMsgId, bodyBytes = Buffer.alloc(0), { iVersion = 0, dwSvrPkgSeq = 0, dwReserve = 0 } = {}) {
  const head = Buffer.allocUnsafe(16);
  head.writeUInt32BE(dwMsgId >>> 0, 0);
  head.writeInt32BE(iVersion | 0, 4);
  head.writeUInt32BE(dwSvrPkgSeq >>> 0, 8);
  head.writeUInt32BE(dwReserve >>> 0, 12);
  const body = Buffer.isBuffer(bodyBytes) ? bodyBytes : Buffer.from(bodyBytes);
  return Buffer.concat([head, body]);
}

function tryReadCspkg(buf) {
  if (buf.length < 16) return null;
  const dwMsgId = buf.readUInt32BE(0);
  const iVersion = buf.readInt32BE(4);
  const dwSvrPkgSeq = buf.readUInt32BE(8);
  const dwReserve = buf.readUInt32BE(12);
  if (dwMsgId > 0 && dwMsgId < 100000 && iVersion >= 0 && iVersion <= 20000) {
    return {
      head: { dwMsgId, iVersion, dwSvrPkgSeq, dwReserve },
      payload: Buffer.from(buf.subarray(16)),
    };
  }
  return null;
}

export function unpackCspkg(raw) {
  const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (data.length < 4) {
    throw new Error(`CSPkgHead underflow: ${data.length}B`);
  }
  const direct = tryReadCspkg(data);
  if (direct) return direct;

  let lastErr = null;
  for (const off of [0, 4, 8, 12]) {
    if (data.length <= off) continue;
    const slice = data.subarray(off);
    for (const decompFn of [zlib.inflateSync, lz4BlockDecompress]) {
      try {
        const decompressed = decompFn(slice);
        const parsed = tryReadCspkg(decompressed);
        if (parsed) return parsed;
      } catch (err) {
        lastErr = err;
      }
    }
  }
  throw new Error(`CSPkgHead decompress unpack failed (${data.length}B): ${lastErr?.message || lastErr}`);
}

// ---------------------------------------------------------------------------
// Garena GOP, MSDK v5, Universal SSO & Shopee Captcha Crypto
// ---------------------------------------------------------------------------

export function gopHmacSign(rawBody, key) {
  return crypto.createHmac('sha256', Buffer.from(key, 'ascii')).update(Buffer.from(rawBody, 'ascii')).digest('hex');
}

export function msdkUrlSig(pathWithLeadingSlash, queryStr, body, sdkKey, { encrypt = false } = {}) {
  const src = queryStr
    ? `${pathWithLeadingSlash}?${queryStr}${sdkKey}${body}`
    : `${pathWithLeadingSlash}${sdkKey}${body}`;
  const digest = crypto.createHash('md5').update(Buffer.from(src, 'utf8')).digest('hex');
  return encrypt ? `${digest}1` : digest;
}

function msdkCipherKey(sdkKey, sig) {
  const hex = crypto.createHash('md5').update(Buffer.from(`MSDK_ENCRYPT${sdkKey}${sig}`, 'utf8')).digest('hex');
  return Buffer.from(hex, 'ascii');
}

export function msdkBodyEncode(rawJson, sdkKey, sig) {
  const pt = Buffer.from(rawJson, 'utf8');
  const key = msdkCipherKey(sdkKey, sig);
  const out = Buffer.allocUnsafe(pt.length);
  for (let i = 0; i < pt.length; i++) {
    out[i] = pt[i] ^ key[i % key.length];
  }
  return Buffer.from(out.toString('base64'), 'ascii');
}

export function msdkBodyDecode(encodedBody, sdkKey, sig) {
  const str = Buffer.isBuffer(encodedBody) ? encodedBody.toString('ascii').trim() : String(encodedBody).trim();
  const ct = Buffer.from(str, 'base64');
  const key = msdkCipherKey(sdkKey, sig);
  const out = Buffer.allocUnsafe(ct.length);
  for (let i = 0; i < ct.length; i++) {
    out[i] = ct[i] ^ key[i % key.length];
  }
  return out.toString('utf8');
}

export function garenaSsoEncryptPassword(password, key1, key2) {
  const rawPw = Buffer.from(String(password), 'utf8');
  const md5Raw = crypto.createHash('md5').update(rawPw).digest();
  const md5Hex = md5Raw.toString('hex');
  const step1 = crypto.createHash('sha256').update(Buffer.from(md5Hex + key1, 'utf8')).digest('hex');
  const keyBytes = crypto.createHash('sha256').update(Buffer.from(step1 + key2, 'utf8')).digest();
  const cipher = crypto.createCipheriv('aes-256-ecb', keyBytes, null);
  cipher.setAutoPadding(false);
  const ct = Buffer.concat([cipher.update(md5Raw), cipher.final()]);
  return ct.subarray(0, 16).toString('hex');
}

function shopeeEvpKey(passphrase, salt) {
  const pw = Buffer.from(passphrase, 'utf8');
  let d = Buffer.alloc(0);
  let dPrev = Buffer.alloc(0);
  while (d.length < 48) {
    dPrev = crypto.createHash('md5').update(Buffer.concat([dPrev, pw, salt])).digest();
    d = Buffer.concat([d, dPrev]);
  }
  return { key: d.subarray(0, 32), iv: d.subarray(32, 48) };
}

export function shopeeEncrypt(dataStr, passphrase = SHOPEE_CAPTCHA_KEY) {
  const salt = crypto.randomBytes(8);
  const { key, iv } = shopeeEvpKey(passphrase, salt);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const ct = Buffer.concat([cipher.update(Buffer.from(dataStr, 'utf8')), cipher.final()]);
  return Buffer.concat([Buffer.from('Salted__', 'ascii'), salt, ct]).toString('base64');
}

export function shopeeDecrypt(encB64, passphrase = SHOPEE_CAPTCHA_KEY) {
  const raw = Buffer.from(String(encB64), 'base64');
  const salt = raw.subarray(8, 16);
  const ct = raw.subarray(16);
  const { key, iv } = shopeeEvpKey(passphrase, salt);
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return pt.toString('utf8');
}
