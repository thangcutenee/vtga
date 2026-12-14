import net from 'node:net';
import { CSPKG_CURRENT_VERSION, DEFAULT_LOBBY_PORT, MSDK_GAME_ID } from './config.js';
import {
  DEFAULT_DH_PRIME_HEX,
  ENC_NONE,
  ENC_TAES,
  HEAD_CMD_ACK,
  HEAD_CMD_AUTH_RSP,
  HEAD_CMD_BINGO,
  HEAD_CMD_CSTOP,
  HEAD_CMD_DATA,
  HEAD_CMD_SSTOP,
  HEAD_CMD_TRANS_DATA,
  KEY_RAWDH,
  KEY_SERVER,
  dhComputeAesKey,
  dhGenerateKeypair,
  packAuthReqFrame,
  packCspkg,
  packEncryptedDataFrame,
  packSynFrame,
  packTgcpFrame,
  splitTgcpStream,
  unpackCspkg,
  unpackTgcpFrame,
} from './crypto.js';

function createDeferred() {
  let resolve;
  let reject;
  let done = false;
  const promise = new Promise((res, rej) => {
    resolve = (v) => {
      if (done) return;
      done = true;
      res(v);
    };
    reject = (e) => {
      if (done) return;
      done = true;
      rej(e);
    };
  });
  return {
    promise,
    resolve,
    reject,
    isDone: () => done,
  };
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export class TConndClient {
  constructor({ encMethod = ENC_TAES, keyMode = KEY_SERVER, cutVer = 8, wCmd = 8 } = {}) {
    this.encMethod = encMethod;
    this.keyMode = keyMode;
    this.cutVer = cutVer;
    this.wCmd = wCmd;

    this._socket = null;
    this._rxBuf = Buffer.alloc(0);
    this._txSeq = 0;
    this._cspkgSeq = 0;
    this._curSvrPkgSeq = 0;
    this.sessionKey = null;
    this.connected = false;
    this.closedReason = '';
    this.lastStopReason = null;
    this._phase = 'idle';

    this._ackWaiter = null;
    this._authWaiter = null;
    this._cspkgWaiters = [];
    this._pushHandlers = new Map();
    this._anyPushHandlers = [];
    this._hbTimer = null;
  }

  _nextSeq() {
    this._txSeq += 1;
    return this._txSeq;
  }

  _nextCspkgSeq() {
    this._cspkgSeq += 1;
    return this._cspkgSeq;
  }

  onPush(msgId, cb) {
    if (!this._pushHandlers.has(msgId)) this._pushHandlers.set(msgId, []);
    this._pushHandlers.get(msgId).push(cb);
  }

  onAnyPush(cb) {
    this._anyPushHandlers.push(cb);
  }

  async connect(
    host,
    port = DEFAULT_LOBBY_PORT,
    { openId, accessToken = '', authType = 10000, appId = 0, appIdStr = MSDK_GAME_ID, timeoutMs = 10000 } = {}
  ) {
    this._txSeq = 0;
    this._cspkgSeq = 0;
    this._curSvrPkgSeq = 0;
    this._rxBuf = Buffer.alloc(0);
    this.sessionKey = null;
    this.lastStopReason = null;
    this.closedReason = '';
    this._phase = 'connecting';

    const socket = await withTimeout(
      new Promise((resolve, reject) => {
        const s = net.connect({ host, port });
        s.once('connect', () => {
          s.setNoDelay(true);
          resolve(s);
        });
        s.once('error', reject);
      }),
      timeoutMs,
      `TConnd TCP connect (${host}:${port})`
    );

    this._socket = socket;
    this.connected = true;

    let dhPrime = BigInt('0x' + DEFAULT_DH_PRIME_HEX);
    let dhPriv = 0n;
    let dhPubBytes = Buffer.alloc(0);
    if (this.keyMode === KEY_RAWDH) {
      const kp = dhGenerateKeypair();
      dhPrime = kp.prime;
      dhPriv = kp.priv;
      dhPubBytes = kp.pubBytes;
    }

    socket.on('data', (chunk) => this._onSocketData(chunk));
    socket.on('error', (err) => {
      this.closedReason = this.closedReason || err.message || 'Socket error';
      this.connected = false;
      this._failPendingWaiters(new Error(this.closedReason));
    });
    socket.on('close', () => {
      this.closedReason = this.closedReason || 'EOF from TConnd';
      this.connected = false;
      this._failPendingWaiters(new Error(this.closedReason));
    });

    this._ackWaiter = createDeferred();
    this._phase = 'syn';
    const synFrame = packSynFrame({
      seq: this._nextSeq(),
      openId,
      encMethod: this.encMethod,
      keyMode: this.keyMode,
      authType,
      appId,
      dhPub: dhPubBytes,
      cutVer: this.cutVer,
      wCmd: this.wCmd,
    });
    this._sendRaw(synFrame);

    const ackFrame = await withTimeout(this._ackWaiter.promise, timeoutMs, 'TConnd SYN_ACK');
    this._ackWaiter = null;

    if (ackFrame.ackInfo) {
      if (ackFrame.ackInfo.keyMode === KEY_SERVER && ackFrame.ackInfo.sessionKey.length > 0) {
        this.sessionKey = ackFrame.ackInfo.sessionKey;
      } else if (ackFrame.ackInfo.keyMode === KEY_RAWDH && ackFrame.ackInfo.peerDhPub.length > 0) {
        this.sessionKey = dhComputeAesKey(ackFrame.ackInfo.peerDhPub, dhPriv, dhPrime);
      }
    }

    if (accessToken && ackFrame.ackInfo && ackFrame.ackInfo.hasAuthRsp === 0) {
      this._phase = 'auth';
      this._authWaiter = createDeferred();
      const authReq = packAuthReqFrame({
        seq: this._nextSeq(),
        appIdStr,
        accessToken,
        sessionKey: this.sessionKey,
        encMethod: this.encMethod,
        cutVer: this.cutVer,
        wCmd: this.wCmd,
      });
      this._sendRaw(authReq);
      try {
        await withTimeout(this._authWaiter.promise, timeoutMs, 'TConnd AUTH_RSP');
      } finally {
        this._authWaiter = null;
      }
    }

    this._phase = 'data';
    this._startHeartbeat();
  }

  _sendRaw(data) {
    if (!this._socket || this._socket.destroyed) {
      throw new Error('TConnd socket is not connected');
    }
    this._socket.write(data);
  }

  sendCspkg(dwMsgId, body = Buffer.alloc(0), { iVersion = CSPKG_CURRENT_VERSION } = {}) {
    const cseq = this._nextCspkgSeq();
    const cspkg = packCspkg(dwMsgId, body, {
      iVersion,
      dwSvrPkgSeq: this._curSvrPkgSeq,
      dwReserve: cseq,
    });
    const frame = packEncryptedDataFrame({
      seq: this._nextSeq(),
      payload: cspkg,
      sessionKey: this.sessionKey,
      encMethod: this.sessionKey ? this.encMethod : ENC_NONE,
      cutVer: this.cutVer,
      wCmd: this.wCmd,
    });
    this._sendRaw(frame);
    return cseq;
  }

  async requestCspkg(dwMsgId, body = Buffer.alloc(0), { waitMsgIds, timeoutMs = 10000 } = {}) {
    const targets = new Set(Array.isArray(waitMsgIds) ? waitMsgIds : [waitMsgIds]);
    const deferred = createDeferred();
    const entry = { targets, deferred };
    this._cspkgWaiters.push(entry);
    try {
      this.sendCspkg(dwMsgId, body);
      return await withTimeout(deferred.promise, timeoutMs, `CSPkg ${dwMsgId} response`);
    } finally {
      const idx = this._cspkgWaiters.indexOf(entry);
      if (idx !== -1) this._cspkgWaiters.splice(idx, 1);
    }
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this._hbTimer = setInterval(() => {
      if (!this.connected || !this.sessionKey) return;
      try {
        const ms = Date.now() & 0xffffffff;
        const buf = Buffer.allocUnsafe(8);
        buf.writeUInt32BE(ms >>> 0, 0);
        buf.writeUInt32BE((this._cspkgSeq + 1) >>> 0, 4);
        this.sendCspkg(1261, buf);
      } catch {
        // ignore heartbeat write error
      }
    }, 5000);
    if (this._hbTimer.unref) this._hbTimer.unref();
  }

  _stopHeartbeat() {
    if (this._hbTimer) {
      clearInterval(this._hbTimer);
      this._hbTimer = null;
    }
  }

  _onSocketData(chunk) {
    try {
      this._rxBuf = Buffer.concat([this._rxBuf, chunk]);
      const { frames, remaining } = splitTgcpStream(this._rxBuf);
      this._rxBuf = remaining;
      for (const raw of frames) {
        const frame = unpackTgcpFrame(raw, {
          sessionKey: this.sessionKey,
          encMethod: this.encMethod,
        });
        this._dispatchTgcpFrame(frame);
      }
    } catch (err) {
      this.closedReason = err.message || String(err);
      this.connected = false;
      this._failPendingWaiters(err);
      if (this._socket && !this._socket.destroyed) this._socket.destroy();
    }
  }

  _dispatchTgcpFrame(frame) {
    if (frame.wHeadCmd === HEAD_CMD_ACK) {
      if (this._ackWaiter && !this._ackWaiter.isDone()) this._ackWaiter.resolve(frame);
      return;
    }
    if (frame.wHeadCmd === HEAD_CMD_AUTH_RSP) {
      if (this._authWaiter && !this._authWaiter.isDone()) this._authWaiter.resolve(frame);
      return;
    }
    if (frame.wHeadCmd === HEAD_CMD_BINGO) {
      return;
    }
    if (frame.wHeadCmd === HEAD_CMD_SSTOP) {
      const reason = frame.body.length >= 4 ? frame.body.readInt32BE(0) : -1;
      this.lastStopReason = reason;
      this.closedReason = `SSTOP reason=${reason} (phase=${this._phase})`;
      this.connected = false;
      this._failPendingWaiters(new Error(this.closedReason));
      return;
    }
    if ((frame.wHeadCmd === HEAD_CMD_DATA || frame.wHeadCmd === HEAD_CMD_TRANS_DATA) && frame.body.length >= 4) {
      let parsed;
      try {
        parsed = unpackCspkg(frame.body);
      } catch {
        return;
      }
      const { head, payload } = parsed;
      if (head.dwSvrPkgSeq) this._curSvrPkgSeq = head.dwSvrPkgSeq;

      for (const entry of [...this._cspkgWaiters]) {
        if (entry.targets.has(head.dwMsgId) && !entry.deferred.isDone()) {
          entry.deferred.resolve({ head, payload });
        }
      }

      const handlers = this._pushHandlers.get(head.dwMsgId) || [];
      for (const cb of handlers) {
        try {
          cb(head, payload);
        } catch {
          // isolate handler errors
        }
      }
      for (const cb of this._anyPushHandlers) {
        try {
          cb(head, payload);
        } catch {
          // isolate trace errors
        }
      }
    }
  }

  _failPendingWaiters(err) {
    if (this._ackWaiter && !this._ackWaiter.isDone()) this._ackWaiter.reject(err);
    if (this._authWaiter && !this._authWaiter.isDone()) this._authWaiter.reject(err);
    for (const entry of this._cspkgWaiters) {
      if (!entry.deferred.isDone()) entry.deferred.reject(err);
    }
  }

  async close() {
    const wasConnected = this.connected;
    this.connected = false;
    this._stopHeartbeat();
    if (wasConnected && this._socket && !this._socket.destroyed) {
      try {
        const cstop = packTgcpFrame({
          wHeadCmd: HEAD_CMD_CSTOP,
          seq: this._nextSeq(),
          body: Buffer.alloc(4),
          cutVer: this.cutVer,
          wCmd: this.wCmd,
        });
        this._socket.write(cstop);
      } catch {
        // ignore
      }
    }
    if (this._socket) {
      try {
        this._socket.end();
        this._socket.destroy();
      } catch {
        // ignore
      }
      this._socket = null;
    }
  }
}
