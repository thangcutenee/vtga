import {
  CLIENT_APP_VERSION,
  CLIENT_APP_VER_INT,
  CLIENT_RES_VER_INT,
  DEFAULT_LOGIC_WORLD_ID,
  formatVersionInt,
  parseVersionInt,
} from './config.js';
import { TdrReadBuf, TdrWriteBuf } from './crypto.js';
import { LqAssetCatalog } from './catalog.js';
import { canonicalizeHeroName, formatSkinDisplayName } from './skin-tiers.js';

export const SCID_CMD_LOGIN_REDIRECT_NTF = 997;
export const CSID_CMD_GAMELOGINREQ = 1002;
export const SCID_CMD_GAMELOGINRSP = 1003;
export const SCID_NTF_ACNT_REGISTER = 1007;
export const SCID_CMD_LOGINFINISH_NTF = 1013;
export const SCID_CMD_RELOGINNOW = 1014;
export const CSID_CMD_LOGINSYN_RSP = 1019;
export const SCID_OFFINGRESTART_REQ = 1040;
export const CSID_OFFINGRESTART_RSP = 1041;
export const SCID_NTF_ACNT_BAN = 1042;
export const SCID_NTF_PKGDETAIL = 1109;
export const CSID_CMD_ACNTCOUPONS = 1150;
export const SCID_CMD_ACNTCOUPONS = 1151;
export const CS_COUPONS_PAYTYPE_LOGIN = 4;
export const SCID_NTF_ERRCODE = 1190;
export const SCID_ACNTHEROINFO_NTY = 1802;
export const SCID_GAME_VIP_NTF = 4600;

// ResData.ErrorCode (AovTdr.dll) — login/session error codes returned via 1190
export const ERR_ERRCLTVERSION = 91121;
export const VERSION_MISMATCH_ERR_CODES = new Set([91113, 91114, ERR_ERRCLTVERSION]);
export const LOGIN_ERROR_CODE_NAMES = {
  91112: 'Err_Reconnlogicworldidinvalid',
  91113: 'Err_Versionupdkick',
  91114: 'Err_Updclt',
  91115: 'Err_Svroam',
  91116: 'Err_Protocolerr',
  91117: 'Err_Duplicatelogin',
  91118: 'Err_Gamesvrshutdown',
  91119: 'Err_Notinwhitelist',
  91120: 'Err_Inblacklist',
  91121: 'Err_Errcltversion',
  91122: 'Err_Redirect_Gamesvr',
  91123: 'Err_Registername',
  91124: 'Err_Roomname',
  91125: 'Err_Registerlimitofperday',
  91126: 'Err_Banacnt',
  91127: 'Err_Onlinechkerrrelogin',
  91128: 'Err_Loginlimit',
  91129: 'Err_Registerlimitoftotal',
  91130: 'Err_Not_Alpha_And_Num',
  91132: 'Err_Hashchkinvalid',
};

export function createAccountState(worldId = DEFAULT_LOGIC_WORLD_ID) {
  return {
    role_exists: false,
    role_name: '',
    head_url: '',
    uid: '0',
    obj_id: 0,
    world_id: worldId,
    client_type: 2,
    lobby_endpoint: '',
    login_result_id: -1,
    ban_info: null,
    last_err_info: null,
    garena_profile: {},
    level: 1,
    pvp_level: 1,
    rank_grade: 0,
    rank_class: 0,
    ruby: 0,
    gold: 0,
    skin_coins: 0,
    symbol_coins: 0,
    coupons: 0,
    total_save_coupons: 0,
    limit_coupons: 0,
    vip_level: 0,
    vip_max_level: 0,
    vip_score: 0,
    last_recharge_ts: 0,
    bag_list: [],
    heroes: [],
    skins: [],
    limit_skins: [],
    default_skins_count: 0,
    skin_wakes: {},
    skin_components: [],
    skin_motions: [],
    raw_skin_bits: new Map(), // heroId -> BigInt bitmask
    hero_info_synced: false,
    bag_synced: false,
    coupons_synced: false,
    login_finished: false,
    parse_warnings: [],
  };
}

export function packClientInfoData({ appVersion = CLIENT_APP_VERSION } = {}) {
  const w = new TdrWriteBuf();
  w.writeLen32Cstr('iOS 17.0');
  w.writeLen32Cstr('iPhone14,2');
  w.writeLen32Cstr('Viettel');
  w.writeLen32Cstr('WIFI');
  w.writeI32(1004);
  w.writeLen32Cstr(appVersion || CLIENT_APP_VERSION);
  w.writeI32(4096);
  w.writeLen32Cstr('0.0.0.0');
  w.writeLen32Cstr('1789525');
  w.writeI32(0);
  w.writeI32(0);
  w.writeLen32Cstr('');
  w.writeLen32Cstr('iPhone');
  w.writeLen32Cstr('Vietnamese');
  w.writeLen32Cstr('');
  w.writeLen32Cstr('');
  w.writeI32(1920);
  w.writeI32(1080);
  w.writeLen32Cstr('Apple A15 GPU 6');
  w.writeU32(2);
  w.writeLen32Cstr('');
  w.writeLen32Cstr('00000000-0000-0000-0000-000000000000');
  w.writeLen32Cstr('');
  w.writeI32(3200);
  w.writeI32(128000);
  w.writeI32(64000);
  w.writeI32(128000);
  w.writeI32(64000);
  w.writeI32(0);
  return w.toBuffer();
}

export function packGameLoginReq({
  openId,
  worldId = DEFAULT_LOGIC_WORLD_ID,
  taccZoneId = DEFAULT_LOGIC_WORLD_ID,
  uid = 0n,
  clientType = 2,
  language = 200300500,
  appVersion = null,
  appVerInt = CLIENT_APP_VER_INT,
  resVerInt = CLIENT_RES_VER_INT,
  svnVer = 1789525,
}) {
  const effAppVerStr =
    appVersion || (appVerInt !== CLIENT_APP_VER_INT ? formatVersionInt(appVerInt) : CLIENT_APP_VERSION);
  const w = new TdrWriteBuf();
  w.writeI32(appVerInt);
  w.writeI32(resVerInt);
  w.writeBytes(packClientInfoData({ appVersion: effAppVerStr }));
  w.writeU64(0n);
  w.writeI32(worldId);
  w.writeU32(taccZoneId);
  w.writeLen32Cstr('');
  w.writeU8(0);
  w.writeU32(language);
  w.writeLen32Cstr(openId);
  w.writeI32(0);
  w.writeLen32Cstr('00000000-0000-0000-0000-000000000000');
  w.writeLen32Cstr('');
  w.writeU16(0);
  w.writeLen32Cstr('');
  w.writeI32(svnVer);
  w.writeU8(0);
  w.writeLen32Cstr('');
  w.writeLen32Cstr('');
  w.writeLen32Cstr('AppStore');
  w.writeLen32Cstr('0');
  w.writeI32(clientType);
  w.writeU64(BigInt(uid || 0));
  w.writeU8(1);
  w.writeU8(1);
  w.writeLen32Cstr('Garena');
  return w.toBuffer();
}

export function packLoginSynRsp({ openKey = '', pf = '' } = {}) {
  const w = new TdrWriteBuf();
  w.writeLen32Cstr(String(openKey || ''));
  w.writeLen32Cstr(String(pf || ''));
  return w.toBuffer();
}

export function packAcntCouponsReq(payType = CS_COUPONS_PAYTYPE_LOGIN) {
  const w = new TdrWriteBuf();
  w.writeU8(payType & 0xff);
  return w.toBuffer();
}

export function unpackScpkgGameVipNtf(body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  if (buf.length < 24) {
    return { vip_score: 0, vip_level: 0, vip_max_level: 0, last_recharge_ts: 0 };
  }
  const r = new TdrReadBuf(buf);
  r.readU32(); // dwNtfType
  const vipScore = r.readU32();
  const vipLevel = r.readU32();
  r.readU32(); // dwHeadIconId
  r.readU32(); // dwPendantId
  const privNum = r.readI32();
  if (privNum > 0 && privNum <= 256 && r.remaining >= privNum) {
    r.readBytes(privNum);
  }
  const vipMaxLevel = r.remaining >= 4 ? r.readU32() : vipLevel;
  const lastRechargeTs = r.remaining >= 4 ? r.readU32() : 0;
  return {
    vip_score: vipScore,
    vip_level: vipLevel,
    vip_max_level: vipMaxLevel,
    last_recharge_ts: lastRechargeTs,
  };
}

export function unpackScpkgAcntCoupons(body) {
  const r = new TdrReadBuf(body);
  const coupons = r.remaining >= 8 ? Number(r.readI64BigInt()) : 0;
  const totalSave = r.remaining >= 8 ? Number(r.readI64BigInt()) : 0;
  const limitCoupons = r.remaining >= 8 ? Number(r.readI64BigInt()) : 0;
  return {
    coupons: Math.max(0, coupons),
    total_save_coupons: Math.max(0, totalSave),
    limit_coupons: Math.max(0, limitCoupons),
  };
}

function formatUnixTsVn(ts) {
  const d = new Date((Number(ts) + 7 * 3600) * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC+7`;
}

export function unpackScpkgNtfErrcode(body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  if (buf.length < 4) {
    return {
      msg_id: SCID_NTF_ERRCODE,
      err_code: -1,
      name: 'Err_Unknown',
      args_count: 0,
      select_type: 0,
      raw_hex: buf.toString('hex'),
      message: `SCID_NTF_ERRCODE payload ngắn (${buf.length}B)`,
    };
  }
  const r = new TdrReadBuf(buf);
  const errCode = r.readI32();
  const argsCount = r.remaining >= 1 ? r.readU8() : 0;
  const selectType = argsCount === 0 && r.remaining >= 4 ? r.readI32() : 0;
  const name = LOGIN_ERROR_CODE_NAMES[errCode] || `Err_${errCode}`;
  const message = VERSION_MISMATCH_ERR_CODES.has(errCode)
    ? `Phiên bản client/tài nguyên không khớp với server (${name}=${errCode})`
    : `Server trả lỗi ${name} (code=${errCode})`;
  return {
    msg_id: SCID_NTF_ERRCODE,
    err_code: errCode,
    name,
    args_count: argsCount,
    select_type: selectType,
    raw_hex: buf.toString('hex'),
    message,
  };
}

export function unpackScpkgAcntBan(body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  let message = '';
  let strOff = -1;
  const isPrintableText = (s) => s.length > 0 && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(s);

  if (buf.length >= 13) {
    const candLen = buf.readUInt32BE(9);
    if (candLen >= 1 && candLen <= 1024 && 13 + candLen <= buf.length) {
      let end = 13 + candLen;
      while (end > 13 && buf[end - 1] === 0) end--;
      const decoded = buf.subarray(13, end).toString('utf8');
      if (isPrintableText(decoded)) {
        message = decoded;
        strOff = 9;
      }
    }
  }
  if (!message && buf.length >= 6) {
    for (let off = 0; off < buf.length - 5; off++) {
      const candLen = buf.readUInt32BE(off);
      if (candLen >= 4 && candLen <= 1024 && off + 4 + candLen === buf.length) {
        let end = off + 4 + candLen;
        while (end > off + 4 && buf[end - 1] === 0) end--;
        const decoded = buf.subarray(off + 4, end).toString('utf8');
        if (isPrintableText(decoded)) {
          message = decoded;
          strOff = off;
          break;
        }
      }
    }
  }
  let banUntilTs = 0;
  if (strOff >= 4) {
    const tsCand = buf.readUInt32BE(strOff - 4);
    if (tsCand >= 1500000000 && tsCand <= 4102444800) {
      banUntilTs = tsCand;
    }
  }
  return {
    msg_id: SCID_NTF_ACNT_BAN,
    message: message || `Tài khoản bị hạn chế đăng nhập (${buf.length}B)`,
    ban_until_ts: banUntilTs,
    ban_until_text: banUntilTs ? formatUnixTsVn(banUntilTs) : '',
  };
}

function unpackItemDetail(r, itemType) {
  if (itemType === 2 || itemType === 3 || itemType === 5) {
    return { count: r.readI32() };
  }
  if (itemType === 6) {
    return { count: r.readI32(), level: r.readU32() };
  }
  return { reserved: r.readU8(), count: 1 };
}

export function unpackScpkgNtfPkgDetail(body) {
  if (body.length < 3) return [];
  const r = new TdrReadBuf(body);
  r.readU8(); // bType
  const itemCnt = r.readU16();
  const items = [];
  for (let i = 0; i < Math.min(itemCnt, 2000); i++) {
    if (r.remaining < 19) break;
    const uniqueId = r.readU64BigInt().toString();
    const itemType = r.readU16();
    const itemId = r.readU32();
    const addTime = r.readI32();
    const detail = unpackItemDetail(r, itemType);
    const limitGroupId = r.remaining >= 4 ? r.readU32() : 0;
    items.push({
      ullUniqueID: uniqueId,
      item_type: itemType,
      item_id: itemId,
      add_time: addTime,
      count: Number(detail.count ?? 1),
      limit_group_id: limitGroupId,
    });
  }
  return items;
}

function skipSkillArray(r) {
  for (let i = 0; i < 5; i++) {
    r.readU8();
    r.readU16();
  }
  r.readU32();
  for (let i = 0; i < 3; i++) r.readU32();
  const mapCnt = r.readI32();
  for (let i = 0; i < Math.max(0, Math.min(mapCnt, 40)); i++) {
    r.readU32();
    r.readU32();
  }
  r.readU8();
  const newCnt = r.readI32();
  for (let i = 0; i < Math.max(0, Math.min(newCnt, 10)); i++) {
    r.readU8();
    r.readU16();
  }
}

function skipHeroCommonTail(r) {
  r.readBytes(1 + 20 + 5);
  const rankFights = r.readU32();
  const rankWins = r.readU32();
  r.readU32();
  const statNum = r.readU32();
  for (let i = 0; i < Math.min(statNum, 32); i++) r.readBytes(166);
  r.readU32();
  r.readU8();
  r.readBytes(15);
  r.readU32();
  const seasonCnt = r.readU32();
  for (let i = 0; i < Math.min(seasonCnt, 32); i++) r.readBytes(12);
  const levelCnt = r.readU32();
  for (let i = 0; i < Math.min(levelCnt, 32); i++) r.readBytes(4);
  r.readBytes(12);
  r.readU8();
  r.readU8();
  r.readU32();
  r.readU32();
  r.readI32();
  const relCnt = r.readI8();
  for (let i = 0; i < Math.max(0, Math.min(relCnt, 16)); i++) r.readBytes(5);
  r.readBytes(9);
  r.readU32();
  r.readI8();
  r.readI32();
  r.readBytes(16);
  r.readBytes(8);
  r.readBytes(12);
  return { rankFights, rankWins };
}

export function unpackScpkgAcntHeroInfo(body) {
  const r = new TdrReadBuf(body);
  const warnings = [];

  // 1. stHeroCtrlInfo
  const initHeroId = r.readU32();
  const arenaCnt = r.readU16();
  for (let i = 0; i < Math.min(arenaCnt, 256); i++) r.readU32();
  const freeCnt = r.readU8();
  for (let i = 0; i < Math.min(freeCnt, 128); i++) {
    r.readU32();
    r.readU8();
    r.readU16();
    r.readU32();
    r.readBytes(12);
    const mapCnt = r.readI32();
    for (let j = 0; j < Math.max(0, Math.min(mapCnt, 40)); j++) {
      r.readU32();
      r.readU32();
    }
    r.readU8();
    r.readU32();
  }

  // 2. stSkinInfo
  const skinHeroNum = r.readU32();
  const skinBitsByHero = new Map();
  for (let i = 0; i < Math.min(skinHeroNum, 512); i++) {
    const hid = r.readU32();
    const bits = r.readU64BigInt();
    skinBitsByHero.set(hid, bits);
  }

  const heroes = [];
  const limitSkins = [];
  const skinWakes = {};
  const skinComponents = [];
  const skinMotions = [];

  try {
    // 3. stBattleListInfo
    const blNum = r.readU32();
    for (let i = 0; i < Math.min(blNum, 128); i++) {
      r.readU32();
      const wCnt = r.readU16();
      for (let j = 0; j < Math.min(wCnt, 64); j++) r.readU32();
    }

    // 4. stHeroInfo
    const heroNum = r.readU32();
    for (let i = 0; i < Math.min(heroNum, 512); i++) {
      const hid = r.readU32();
      const maskBits = r.readU32();
      const hLv = r.readU16();
      const hStar = r.readU16();
      r.readU16();
      r.readU16();
      r.readU32();
      skipSkillArray(r);
      r.readU32();
      const profVal = r.readU32();
      const profLv = r.readU8();
      r.readU8();
      const wearSkinId = r.readU16();
      const winNum = r.readU32();
      const loseNum = r.readU32();
      const { rankFights, rankWins } = skipHeroCommonTail(r);
      for (let g = 0; g < 6; g++) {
        const gt = r.readU16();
        r.readU32();
        r.readU64BigInt();
        unpackItemDetail(r, gt);
      }
      heroes.push({
        hero_id: hid,
        mask_bits: maskBits,
        level: hLv,
        star: hStar,
        wear_skin_id: wearSkinId,
        win: winNum,
        lose: loseNum,
        rank_games: rankFights,
        rank_wins: rankWins,
        proficiency: profVal,
        proficiency_lv: profLv,
      });
    }

    // 5. stLimitSkinInfo
    const limNum = r.readU32();
    for (let i = 0; i < Math.min(limNum, 512); i++) {
      limitSkins.push({
        uni_id: r.readU32(),
        deadline: r.readU32(),
        installment_deadline: r.readU32(),
        source_deadline: r.readU32(),
      });
    }

    // 6. stSelfDefineEquipInfo
    r.readU32();
    const eqHeroNum = r.readU16();
    for (let i = 0; i < Math.min(eqHeroNum, 512); i++) r.readBytes(36);
    const eqNewNum = r.readU32();
    for (let i = 0; i < Math.min(eqNewNum, 512); i++) {
      r.readU32();
      r.readU32();
      const dCnt = r.readU32();
      for (let j = 0; j < Math.min(dCnt, 16); j++) {
        r.readU8();
        const nEq = r.readU32();
        for (let k = 0; k < Math.min(nEq, 16); k++) r.readU32();
        r.readU32();
        r.readU32();
        const nameLen = r.readU32();
        r.readBytes(Math.min(nameLen, 256));
        r.readU8();
      }
    }

    // 7. stSkinWakeInfo (EVO levels)
    const wakeCnt = r.readI32();
    for (let i = 0; i < Math.max(0, Math.min(wakeCnt, 256)); i++) {
      const wHid = r.readU32();
      const wGrp = r.readI8();
      const wExp = r.readU32();
      const wLpt = r.readI32();
      r.readI8();
      const wSkinId = r.readU32();
      const wLv = r.readU8();
      const wMask = r.readU64BigInt().toString();
      const wWearLv = r.readU8();
      const wWearMask = r.readU64BigInt().toString();
      skinWakes[wSkinId || wHid * 100] = {
        hero_id: wHid,
        wake_skin_id: wSkinId,
        group: wGrp,
        exp: wExp,
        lucky_point: wLpt,
        wake_level: wLv,
        wake_feature_mask: wMask,
        wear_level: wWearLv,
        wear_feature_mask: wWearMask,
      };
    }
    const achCnt = r.readI32();
    for (let i = 0; i < Math.max(0, Math.min(achCnt, 512)); i++) {
      r.readI32();
      r.readI32();
    }

    // 8. stSkinComponentInfo
    const compHoldCnt = r.readI32();
    for (let i = 0; i < Math.max(0, Math.min(compHoldCnt, 2048)); i++) {
      skinComponents.push({
        component_id: r.readI32(),
        deadline: r.readU32(),
        is_used: Boolean(r.readU8()),
      });
    }
    const compUseCnt = r.readI32();
    for (let i = 0; i < Math.max(0, Math.min(compUseCnt, 1024)); i++) {
      r.readI32();
      const subCnt = r.readI8();
      for (let j = 0; j < Math.max(0, Math.min(subCnt, 16)); j++) {
        r.readI8();
        r.readI32();
      }
    }

    // 9. stSkinMotionInfo
    const motPkgCnt = r.readI32();
    for (let i = 0; i < Math.max(0, Math.min(motPkgCnt, 2048)); i++) {
      const mid = r.readI32();
      r.readU8();
      r.readU8();
      skinMotions.push({ motion_id: mid, deadline: r.readU32() });
    }
  } catch (err) {
    warnings.push(`1802 tail partial (${r.pos}/${body.length}B): ${err.message}`);
  }

  return {
    init_hero_id: initHeroId,
    skin_bits_by_hero: skinBitsByHero,
    heroes,
    limit_skins: limitSkins,
    skin_wakes: skinWakes,
    skin_components: skinComponents,
    skin_motions: skinMotions,
    warnings,
  };
}

export class LobbyClient {
  constructor(transport, catalog, state = createAccountState()) {
    this.transport = transport;
    this.catalog = catalog;
    this.state = state;
    this._syncResolvers = [];
    if (this.transport) {
      this._registerPushHandlers();
    }
  }

  _registerPushHandlers() {
    this.transport.onPush(SCID_CMD_RELOGINNOW, (_h, b) => this._onReloginNow(b));
    this.transport.onPush(SCID_NTF_ACNT_BAN, (_h, b) => this._onBanNtf(b));
    this.transport.onPush(SCID_NTF_ERRCODE, (_h, b) => this._onNtfErrcode(b));
    this.transport.onPush(SCID_CMD_GAMELOGINRSP, (_h, b) => this._parseGameLoginRsp(b));
    this.transport.onPush(SCID_CMD_LOGINFINISH_NTF, () => {
      this.state.login_finished = true;
      this._checkSyncReady();
    });
    this.transport.onPush(SCID_NTF_PKGDETAIL, (_h, b) => this._onPkgDetail(b));
    this.transport.onPush(SCID_CMD_ACNTCOUPONS, (_h, b) => this._onCouponsRsp(b));
    this.transport.onPush(SCID_GAME_VIP_NTF, (_h, b) => this._onGameVipNtf(b));
    this.transport.onPush(SCID_ACNTHEROINFO_NTY, (_h, b) => this._onAcntHeroInfo(b));
  }

  _isSyncReady() {
    return this.state.hero_info_synced && this.state.bag_synced && this.state.login_finished;
  }

  _checkSyncReady() {
    if (this._isSyncReady()) {
      for (const resolve of this._syncResolvers.splice(0)) resolve(true);
    }
  }

  _onReloginNow(body) {
    if (body.length >= 17) {
      const r = new TdrReadBuf(body);
      r.readU8();
      r.readI32();
      this.state.client_type = r.readI32();
      this.state.uid = r.readU64BigInt().toString();
    }
  }

  _onBanNtf(body) {
    this.state.ban_info = unpackScpkgAcntBan(body);
  }

  _onNtfErrcode(body) {
    this.state.last_err_info = unpackScpkgNtfErrcode(body);
  }

  _onCouponsRsp(body) {
    const info = unpackScpkgAcntCoupons(body);
    this.state.coupons = info.coupons;
    this.state.total_save_coupons = info.total_save_coupons;
    this.state.limit_coupons = info.limit_coupons;
    this.state.coupons_synced = true;
  }

  _onGameVipNtf(body) {
    const info = unpackScpkgGameVipNtf(body);
    this.state.vip_score = info.vip_score;
    this.state.vip_level = info.vip_level;
    this.state.vip_max_level = info.vip_max_level;
    this.state.last_recharge_ts = info.last_recharge_ts;
  }

  _onPkgDetail(body) {
    this.catalog.ensureLoaded();
    const rawItems = unpackScpkgNtfPkgDetail(body);
    const enriched = rawItems.map((it) => {
      const meta = this.catalog.getItemInfo(it.item_id);
      return {
        ...it,
        name: meta?.name || `Item #${it.item_id}`,
        prop_type: Number(meta?.type || 0),
        grade: Number(meta?.grade || 0),
        desc: String(meta?.desc || ''),
      };
    });
    if (this.state.bag_list.length === 0) {
      this.state.bag_list = enriched;
    } else {
      const byUid = new Map(this.state.bag_list.map((x) => [String(x.ullUniqueID), x]));
      for (const it of enriched) byUid.set(String(it.ullUniqueID), it);
      this.state.bag_list = [...byUid.values()];
    }
    this.state.bag_synced = true;
    this._checkSyncReady();
  }

  rebuildSkinsFromRaw() {
    this.catalog.ensureLoaded();
    const wearByHero = new Map();
    for (const h of this.state.heroes) {
      h.name = this.catalog.getHeroName(h.hero_id);
      wearByHero.set(Number(h.hero_id), Number(h.wear_skin_id || 0));
    }

    const limitByUni = new Map();
    for (const ls of this.state.limit_skins) {
      if (Number(ls.deadline || 0) > 0) limitByUni.set(Number(ls.uni_id), ls);
    }
    const wakeByUni = this.state.skin_wakes || {};
    const wakeByHero = new Map();
    for (const w of Object.values(wakeByUni)) {
      const wh = Number(w?.hero_id || 0);
      const wlv = Math.max(Number(w?.wake_level || 0), Number(w?.wear_level || 0));
      if (wh && wlv > Number(wakeByHero.get(wh)?.wake_level || 0)) {
        wakeByHero.set(wh, { ...w, wake_level: wlv });
      }
    }
    // Known AoV VN EVO skin uni_ids (each hero currently has at most one EVO skin)
    const KNOWN_EVO_UNI_IDS = new Set([15033, 11620, 13311, 16707]);

    const permanent = [];
    const trials = [];
    let defaultCnt = 0;

    const sortedHeroIds = [...this.state.raw_skin_bits.keys()].sort((a, b) => a - b);
    for (const heroId of sortedHeroIds) {
      const mask = this.state.raw_skin_bits.get(heroId);
      const heroName = this.catalog.getHeroName(heroId);
      const wearSid = wearByHero.get(heroId) || 0;
      for (let skinId = 0; skinId < 64; skinId++) {
        if (((mask >> BigInt(skinId)) & 1n) === 0n) continue;
        if (skinId === 0) {
          defaultCnt += 1;
          continue;
        }
        const spec = this.catalog.getSkin(heroId, skinId);
        const uniId = spec ? spec.uni_id : heroId * 100 + skinId;
        const wakeInfo =
          wakeByUni[uniId] || (KNOWN_EVO_UNI_IDS.has(uniId) ? wakeByHero.get(heroId) : null) || {};
        const wakeLv = Math.max(Number(wakeInfo.wake_level || 0), Number(wakeInfo.wear_level || 0));
        const hnameResolved = canonicalizeHeroName(spec ? spec.hero_name : heroName);
        const snameResolved = spec ? spec.skin_name : `${hnameResolved} #${skinId}`;
        const entry = {
          uni_id: uniId,
          hero_id: heroId,
          skin_id: skinId,
          hero_name: hnameResolved,
          skin_name: snameResolved,
          display_name: formatSkinDisplayName(hnameResolved, snameResolved),
          tier: LqAssetCatalog.classifySkinTier(spec, { wakeLevel: wakeLv }),
          quality: spec ? spec.quality : 0,
          is_limit: spec ? spec.is_limit : false,
          limit_label: spec ? spec.limit_label : '',
          limit_qual_pic: spec ? spec.limit_qual_pic : '',
          limit_label_url: spec ? spec.limit_label_url : '',
          skin_level: spec ? spec.skin_level : 0,
          rank_limit_type: spec ? spec.rank_limit_type : 0,
          coupons_price: spec ? spec.coupons_price : 0,
          get_path: spec ? spec.get_path : '',
          wearing: wearSid === skinId,
          wake_level: wakeLv,
        };
        if (limitByUni.has(uniId)) {
          entry.deadline = Number(limitByUni.get(uniId).deadline || 0);
          trials.push(entry);
        } else {
          permanent.push(entry);
        }
      }
    }

    permanent.sort((a, b) => {
      if (b.wake_level !== a.wake_level) return b.wake_level - a.wake_level;
      if (b.coupons_price !== a.coupons_price) return b.coupons_price - a.coupons_price;
      const cmp = a.hero_name.localeCompare(b.hero_name);
      return cmp !== 0 ? cmp : a.skin_id - b.skin_id;
    });
    trials.sort((a, b) => {
      const cmp = a.hero_name.localeCompare(b.hero_name);
      return cmp !== 0 ? cmp : a.skin_id - b.skin_id;
    });

    this.state.skins = permanent;
    this.state.limit_skins = trials;
    this.state.default_skins_count = defaultCnt;
  }

  _onAcntHeroInfo(body) {
    const parsed = unpackScpkgAcntHeroInfo(body);
    this.state.raw_skin_bits = parsed.skin_bits_by_hero;
    this.state.heroes = parsed.heroes;
    this.state.limit_skins = parsed.limit_skins;
    this.state.skin_wakes = parsed.skin_wakes;
    this.state.skin_components = parsed.skin_components;
    this.state.skin_motions = parsed.skin_motions;
    this.state.parse_warnings.push(...parsed.warnings);
    this.rebuildSkinsFromRaw();
    this.state.hero_info_synced = true;
    this._checkSyncReady();
  }

  _parseGameLoginRsp(body) {
    if (body.length < 24) return -1;
    const r = new TdrReadBuf(body);
    const resultId = r.readI32();
    this.state.login_result_id = resultId;
    this.state.obj_id = r.readU32();
    this.state.uid = r.readU64BigInt().toString();
    const pveLv = Math.max(1, r.readU32());
    r.readU32(); // pveExp
    let pvpLv = pveLv;
    if (r.remaining >= 8) {
      pvpLv = Math.max(1, r.readU32());
      r.readU32(); // pvpExp
    }
    if (r.remaining >= 24) {
      r.readU32();
      r.readU32();
      r.readU32();
      r.readU32();
      r.readU32();
      this.state.role_name = r.readLen32Cstr();
    }
    this.state.pvp_level = pvpLv;
    this.state.level = Math.max(pveLv, pvpLv);
    this.state.role_exists = resultId === 0;

    // Walk deterministic tail to extract rank_grade & rank_class
    try {
      r.readU16();
      r.readU32();
      r.readU32();
      const cnum = r.readU32();
      for (let i = 0; i < Math.min(cnum, 512); i++) {
        r.readU32();
        r.readU8();
        r.readU32();
        r.readU32();
        const pnum = r.readU8();
        for (let j = 0; j < pnum; j++) {
          r.readU8();
          r.readU8();
          r.readU32();
          r.readU32();
        }
        r.readU32();
      }
      const mnum = r.readU32();
      for (let i = 0; i < Math.min(mnum, 256); i++) r.readU32();
      r.readU32();
      r.readU32();
      r.readU32();
      r.readU8();
      const chnum = r.readU8();
      for (let i = 0; i < chnum; i++) {
        const lnum = r.readU8();
        for (let j = 0; j < lnum; j++) {
          r.readI32();
          const dnum = r.readU8();
          for (let k = 0; k < dnum; k++) {
            r.readU8();
            r.readU8();
          }
        }
        const cdnum = r.readU8();
        for (let j = 0; j < cdnum; j++) {
          r.readU8();
          r.readU32();
        }
      }
      for (let b = 0; b < 3; b++) {
        const bn = r.readU32();
        for (let j = 0; j < Math.min(bn, 64); j++) r.readU64BigInt();
      }
      r.readI32();
      const dn = r.readU32();
      for (let i = 0; i < Math.min(dn, 64); i++) {
        r.readI32();
        r.readI32();
      }
      const bn2 = r.readU32();
      for (let i = 0; i < Math.min(bn2, 128); i++) r.readI32();
      r.readU8();
      r.readU32();
      r.readU32();
      for (let b = 0; b < 2; b++) {
        r.readI32();
        r.readI32();
        const sn = r.readU8();
        for (let j = 0; j < sn; j++) {
          r.readI32();
          r.readI32();
        }
      }
      if (r.remaining >= 17) {
        r.readU32();
        r.readU32();
        r.readU32();
        this.state.rank_grade = r.readU8();
        this.state.rank_class = r.readU32();
      }
    } catch {
      // non-fatal
    }

    // Extract coin array (gold, skin_coins, symbol_coins, ruby)
    for (let off = 62; off < body.length - 48; off++) {
      if (body.readUInt32BE(off) === 10 && off + 48 <= body.length) {
        const headUrlLen = body.readUInt32BE(off + 44);
        if (headUrlLen >= 1 && headUrlLen <= 256 && off + 48 + headUrlLen <= body.length) {
          const urlB = body.subarray(off + 48, off + 48 + headUrlLen);
          let asciiOk = urlB[urlB.length - 1] === 0;
          if (asciiOk) {
            for (let k = 0; k < urlB.length - 1; k++) {
              if (urlB[k] < 32 || urlB[k] >= 127) {
                asciiOk = false;
                break;
              }
            }
          }
          if (asciiOk) {
            const rawHead = urlB.subarray(0, urlB.length - 1).toString('utf8').trim();
            if (/^https?:\/\//i.test(rawHead)) {
              this.state.head_url = rawHead;
            }
            this.state.gold = body.readUInt32BE(off + 4 + 1 * 4);
            this.state.skin_coins = body.readUInt32BE(off + 4 + 4 * 4);
            this.state.symbol_coins = body.readUInt32BE(off + 4 + 5 * 4);
            this.state.ruby = body.readUInt32BE(off + 4 + 6 * 4);
            break;
          }
        }
      }
    }
    return resultId;
  }

  async loginGame({
    openId,
    uid = 0n,
    worldId = DEFAULT_LOGIC_WORLD_ID,
    taccZoneId = DEFAULT_LOGIC_WORLD_ID,
    clientType = null,
    appVersion = null,
    resVersion = null,
    appVerInt = null,
    resVerInt = null,
    timeoutMs = 12000,
  }) {
    const effClientType = clientType === null ? this.state.client_type : Number(clientType);
    const effAppVerInt =
      appVerInt !== null ? Number(appVerInt) : appVersion ? parseVersionInt(appVersion) : CLIENT_APP_VER_INT;
    const effResVerInt =
      resVerInt !== null ? Number(resVerInt) : resVersion ? parseVersionInt(resVersion) : CLIENT_RES_VER_INT;
    const effAppVerStr = appVersion || formatVersionInt(effAppVerInt);
    const effResVerStr = resVersion || formatVersionInt(effResVerInt);

    this.state.client_type = effClientType;
    this.state.world_id = worldId;
    this.state.last_err_info = null;

    let verErrResolved = null;
    let resolveVerErr = null;
    const verErrPromise = new Promise((resolve) => {
      resolveVerErr = (info) => {
        if (verErrResolved) return;
        verErrResolved = info;
        resolve(info);
      };
    });

    const onAnyTrace = (h, p) => {
      if (h.dwMsgId === SCID_NTF_ERRCODE) {
        const info = unpackScpkgNtfErrcode(p);
        this.state.last_err_info = info;
        if (VERSION_MISMATCH_ERR_CODES.has(info.err_code)) {
          resolveVerErr(info);
        }
      }
    };
    if (this.transport) {
      this.transport.onAnyPush(onAnyTrace);
    }

    const buildVersionMismatch = (errInfo) => ({
      status: 'version_mismatch',
      err_code: Number(errInfo.err_code),
      err_name: String(errInfo.name),
      message: String(errInfo.message),
      app_version: effAppVerStr,
      res_version: effResVerStr,
      app_ver_int: effAppVerInt,
      res_ver_int: effResVerInt,
    });

    const sendLoginStep = async (cmdId, bodyBuf, waitMsgIds) => {
      if (verErrResolved) return { verErr: verErrResolved };
      const reqPromise = this.transport.requestCspkg(cmdId, bodyBuf, { waitMsgIds, timeoutMs });
      // Suppress unhandled rejection if verErrPromise wins the race before socket closes
      reqPromise.catch(() => {});
      const race = await Promise.race([
        reqPromise.then((res) => ({ kind: 'rsp', res })),
        verErrPromise.then((info) => ({ kind: 'ver_err', info })),
      ]);
      if (race.kind === 'ver_err') {
        return { verErr: race.info };
      }
      return { head: race.res.head, payload: race.res.payload, verErr: null };
    };

    const waitBase = [
      SCID_CMD_GAMELOGINRSP,
      SCID_NTF_ACNT_REGISTER,
      SCID_NTF_ACNT_BAN,
      SCID_CMD_LOGINFINISH_NTF,
      SCID_CMD_LOGIN_REDIRECT_NTF,
      SCID_OFFINGRESTART_REQ,
    ];
    const waitSet = [...waitBase, SCID_CMD_RELOGINNOW];

    try {
      let req = packGameLoginReq({
        openId,
        worldId,
        taccZoneId,
        uid,
        clientType: effClientType,
        appVersion: effAppVerStr,
        appVerInt: effAppVerInt,
        resVerInt: effResVerInt,
      });
      let step = await sendLoginStep(CSID_CMD_GAMELOGINREQ, req, waitSet);
      if (step.verErr) return buildVersionMismatch(step.verErr);
      let { head, payload } = step;

      if (head.dwMsgId === SCID_CMD_RELOGINNOW && payload.length >= 17) {
        const rRel = new TdrReadBuf(payload);
        rRel.readU8();
        rRel.readI32();
        const cltType = rRel.readI32();
        const srvUid = rRel.readU64BigInt();
        this.state.uid = srvUid.toString();
        this.state.client_type = cltType;
        req = packGameLoginReq({
          openId,
          worldId,
          taccZoneId,
          uid: srvUid,
          clientType: cltType,
          appVersion: effAppVerStr,
          appVerInt: effAppVerInt,
          resVerInt: effResVerInt,
        });
        step = await sendLoginStep(CSID_CMD_GAMELOGINREQ, req, waitBase);
        if (step.verErr) return buildVersionMismatch(step.verErr);
        ({ head, payload } = step);
      }

      if (head.dwMsgId === SCID_OFFINGRESTART_REQ) {
        const wOff = new TdrWriteBuf();
        wOff.writeI32(worldId);
        wOff.writeI32(effAppVerInt);
        wOff.writeI32(effResVerInt);
        wOff.writeLen32Cstr('');
        wOff.writeU8(0);
        wOff.writeU8(1);
        wOff.writeI32(200300500);
        wOff.writeI32(1789525);
        wOff.writeU8(0);
        wOff.writeU8(0);
        wOff.writeLen32Cstr('0');
        step = await sendLoginStep(CSID_OFFINGRESTART_RSP, wOff.toBuffer(), [
          SCID_CMD_GAMELOGINRSP,
          SCID_CMD_LOGINFINISH_NTF,
          SCID_CMD_LOGIN_REDIRECT_NTF,
        ]);
        if (step.verErr) return buildVersionMismatch(step.verErr);
        ({ head, payload } = step);
      }

      if (head.dwMsgId === SCID_NTF_ACNT_BAN) {
        const ban = unpackScpkgAcntBan(payload);
        this.state.ban_info = ban;
        return { status: 'banned', ...ban };
      }

      if (head.dwMsgId === SCID_NTF_ACNT_REGISTER) {
        this.state.role_exists = false;
        return { status: 'need_register' };
      }

      if (head.dwMsgId === SCID_CMD_LOGIN_REDIRECT_NTF) {
        const rRed = new TdrReadBuf(payload);
        const redHost = rRed.remaining >= 4 ? rRed.readLen32Cstr() : '';
        const redPort = rRed.remaining >= 2 ? rRed.readU16() : 0;
        return {
          status: 'redirect',
          host: redHost,
          port: redPort,
          uid: this.state.uid,
          client_type: this.state.client_type,
        };
      }

      if (head.dwMsgId === SCID_CMD_GAMELOGINRSP && payload.length >= 24) {
        const resultId = this._parseGameLoginRsp(payload);
        return {
          status: resultId === 0 ? 'logged_in' : 'login_error',
          result_id: resultId,
          role_name: this.state.role_name,
          uid: this.state.uid,
        };
      }

      return { status: 'logged_in', msg_id: head.dwMsgId };
    } catch (err) {
      const errInfo = this.state.last_err_info;
      if (errInfo && VERSION_MISMATCH_ERR_CODES.has(errInfo.err_code)) {
        return buildVersionMismatch(errInfo);
      }
      if (errInfo) {
        throw new Error(`${err.message} | 1190 ${errInfo.name} (${errInfo.err_code})`);
      }
      throw err;
    } finally {
      if (this.transport && Array.isArray(this.transport._anyPushHandlers)) {
        const idx = this.transport._anyPushHandlers.indexOf(onAnyTrace);
        if (idx !== -1) this.transport._anyPushHandlers.splice(idx, 1);
      }
    }
  }

  async waitLobbySync(timeoutMs = 4000) {
    if (this._isSyncReady()) return true;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = this._syncResolvers.indexOf(onReady);
        if (idx !== -1) this._syncResolvers.splice(idx, 1);
        resolve(this.state.hero_info_synced);
      }, timeoutMs);
      const onReady = () => {
        clearTimeout(timer);
        resolve(true);
      };
      this._syncResolvers.push(onReady);
    });
  }

  async fetchCoupons(timeoutMs = 3500, { openKey = '', pf = '', payType = CS_COUPONS_PAYTYPE_LOGIN } = {}) {
    let effTimeout = timeoutMs;
    let effOpenKey = openKey;
    let effPf = pf;
    let effPayType = payType;
    if (timeoutMs && typeof timeoutMs === 'object') {
      effTimeout = Number(timeoutMs.timeoutMs ?? 3500);
      effOpenKey = String(timeoutMs.openKey || '');
      effPf = String(timeoutMs.pf || '');
      effPayType = Number(timeoutMs.payType ?? CS_COUPONS_PAYTYPE_LOGIN);
    }
    try {
      if (this.transport && (effOpenKey || effPf)) {
        this.transport.sendCspkg(CSID_CMD_LOGINSYN_RSP, packLoginSynRsp({ openKey: effOpenKey, pf: effPf }));
      }
      const { payload } = await this.transport.requestCspkg(CSID_CMD_ACNTCOUPONS, packAcntCouponsReq(effPayType), {
        waitMsgIds: SCID_CMD_ACNTCOUPONS,
        timeoutMs: effTimeout,
      });
      this._onCouponsRsp(payload);
    } catch {
      // non-fatal
    }
    return {
      coupons: this.state.coupons,
      total_save_coupons: this.state.total_save_coupons,
      limit_coupons: this.state.limit_coupons,
    };
  }
}
