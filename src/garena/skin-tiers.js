/** Canonical skin display naming & VN tier/Anime classification (ported 1:1 from lq_client/skin_tiers.py). */

export const SKIN_OVERRIDES_BY_UNI_ID = {
  10802: { hero_id: 108, skin_id: 2, hero_name: 'Gildur', skin_name: 'Phượt thủ' },
  11601: { hero_id: 116, skin_id: 1, hero_name: 'Butterfly', skin_name: 'Xuân nữ ngổ ngáo' },
  13317: { hero_id: 133, skin_id: 17, hero_name: 'Valhein', skin_name: 'Chiến thần ẩm thực', is_limit: true },
  13615: { hero_id: 136, skin_id: 15, hero_name: 'Ilumia', skin_name: 'Shuna', is_limit: true },
  51406: { hero_id: 514, skin_id: 6, hero_name: 'Roxie', skin_name: 'Lễ hội hoa', is_limit: true, rank_limit_type: 1 },
};

const HERO_DISPLAY_CANONICAL = {
  'lu bu': 'Lữ Bố',
  lumbur: 'Lumburr',
  teemee: 'TeeMee',
  teeme: 'TeeMee',
  trieu: 'Triệu Vân',
  zanis: 'Triệu Vân',
  vilolet: 'Violet',
  hayatte: 'Hayate',
  hayte: 'Hayate',
  verra: 'Veera',
  yadianna: 'Astrid',
  wukong: 'Ngộ Không',
  sinestra: 'Sinestrea',
  zipskin: 'Zip',
  'paine phi': 'Paine',
  valkath: "Vol'kath",
  ybeneth: "Y'Bneth",
  krrixi: 'Krixi',
  taraa: 'Taara',
  atar: 'Ata',
  crehst: 'Cresht',
};

const HERO_PREFIX_ALIASES = {
  'ngo khong': ['ngo khong', 'ton ngo khong', 'wukong'],
  'ton ngo khong': ['ngo khong', 'ton ngo khong', 'wukong'],
  wukong: ['ngo khong', 'ton ngo khong', 'wukong'],
  'lu bo': ['lu bo', 'lu bu'],
  'lu bu': ['lu bo', 'lu bu'],
  lumbur: ['lumburr', 'lumbur'],
  lumburr: ['lumburr', 'lumbur'],
  trieu: ['trieu van', 'zanis'],
  'trieu van': ['trieu van', 'zanis'],
  zanis: ['trieu van', 'zanis'],
  teemee: ['teemee', 'teeme'],
  teeme: ['teemee', 'teeme'],
  violet: ['violet', 'vilolet'],
  vilolet: ['violet', 'vilolet'],
  hayate: ['hayate', 'hayatte', 'hayte'],
  hayatte: ['hayate', 'hayatte', 'hayte'],
  hayte: ['hayate', 'hayatte', 'hayte'],
  veera: ['veera', 'verra'],
  verra: ['veera', 'verra'],
  sinestrea: ['sinestrea', 'sinestra'],
  sinestra: ['sinestrea', 'sinestra'],
  krixi: ['krixi', 'krrixi'],
  krrixi: ['krixi', 'krrixi'],
  taara: ['taara', 'taraa'],
  taraa: ['taara', 'taraa'],
  ata: ['ata', 'atar'],
  atar: ['ata', 'atar'],
  cresht: ['cresht', 'crehst'],
  crehst: ['cresht', 'crehst'],
  zip: ['zip', 'zipskin'],
  zipskin: ['zip', 'zipskin'],
  paine: ['paine', 'paine phi'],
  'paine phi': ['paine', 'paine phi'],
  'dieu thuyen': ['dieu thuyen'],
  telannas: ['telannas', 'tel annas'],
  elandorr: ['elandorr'],
  'yb neth': ['ybneth', 'ybeneth'],
  ybneth: ['ybneth', 'ybeneth', 'yb neth'],
  ybeneth: ['ybneth', 'ybeneth', 'yb neth'],
  'd arcy': ['darcy'],
  darcy: ['darcy', 'd arcy'],
  'vol kath': ['volkath', 'valkath'],
  volkath: ['volkath', 'valkath', 'vol kath'],
  valkath: ['volkath', 'valkath', 'vol kath'],
  'kil groth': ['kilgroth'],
  kilgroth: ['kilgroth', 'kil groth'],
  'azzen ka': ['azzenka'],
  azzenka: ['azzenka', 'azzen ka'],
  batman: ['kaine', 'batman'],
  kaine: ['kaine', 'batman'],
  'the joker': ['stuart', 'the joker', 'joker', 'ga he'],
  stuart: ['stuart', 'the joker', 'joker', 'ga he'],
  payna: ['helen', 'payna'],
  helen: ['helen', 'payna'],
  yadianna: ['astrid', 'yadianna'],
};

const PRESERVE_RENAMED_PREFIXES = new Set(['kaine', 'stuart', 'helen', 'astrid', 'trieu van']);

export const SSS_SKIN_PATTERNS = [
  'thu nguyen ve than',
  'veres luu ly long mau',
  'luu ly long mau',
  'telannas than su',
  'tan nien ve than',
  'butterfly phuong cuu thien',
  'phuong cuu thien',
  'butterfly binh minh tan the',
  'binh minh tan the',
  'airi bich hai thanh nu',
  'bich hai thanh nu',
  'tulen chi ton kiem tien',
  'chi ton kiem tien',
  'tulen than su',
  'tulen thien co bach trach',
  'thien co bach trach',
  'violet huyet ma than',
  'huyet ma than',
  'violet vong nguyet long co',
  'vong nguyet long co',
  'violet phao hoa neon',
  'phao hoa neon tuyet sac',
  'murad tuyet the than binh',
  'tuyet the than binh',
  'murad thien luan kiem thanh',
  'thien luan kiem thanh',
  'murad chi ton than kiem',
  'chi ton than kiem',
  'liliana ma phap toi thuong',
  'ilumia luong nghi long hau',
  'luong nghi long hau',
  'elandorr mong gioi than chu',
  'mong gioi than chu',
  'aya cong chua cau vong',
  'cong chua cau vong',
  'nakroth quy thuong liep de',
  'quy thuong liep de',
  'nakroth bach dien chien thuong',
  'bach dien chien thuong',
  'yue hon don than ma',
  'hon don than ma',
  'capheny can nguyen dien chu',
  'can nguyen dien chu',
  'hayate tu di thanh de',
  'tu di thanh de',
  'yena huyen cuu thien',
  'huyen cuu thien',
  'dieu thuyen nhat nguyet thanh linh',
  'nhat nguyet thanh linh',
  'dieu thuyen nhat nguyet than linh',
  'nhat nguyet than linh',
  'laville tho san truy anh',
  'tho san truy anh',
  'tulen satoru gojo',
  'tulen gojo',
  'satoru gojo',
  'krixi terrible tornado',
  'krixi tatsumaki',
  'terrible tornado',
  'iggy rimuru',
  'rimuru tempest',
];

export const SS_SKIN_PATTERNS = [
  'kim ngu than nu',
  'yena wave',
  'liliana wave',
  'dieu thuyen wave',
  'sinestrea wave',
  'than giap xich diem',
  'ky nguyen ho phach',
  'murad sieu viet',
  'airi kiemono',
  'airi bach kimono',
  'veres kimono',
  'nakroth sieu viet',
  'ngo khong sieu viet',
  'nakroth loi quang su',
  'valhein xa than kagutsuchi',
  'ngo khong nhoc ti ba dao',
  'richter than kiem susanoo',
  'richter kiem than susanoo',
  'omen dao phu tan the',
  'butterfly nu quai noi loan',
  'yorn the tu nguyet toc',
  'yorn ve binh ngan ha',
  'violet than long ty ty',
  'violet tiec bai bien',
  'valhein vu khi toi thuong',
  'lauriel thien su cong nghe',
  'lauriel tinh van su',
  'lauriel phi thien',
  'lauriel phuong hoang le hoa',
  'tulen tan than phong loi',
  'enzo sat than bach ho',
  'hayate thong soai da ung',
  'ngo khong tan nien vo than',
  'mina linh xa yeu vu',
  'dieu thuyen that tich tien tu',
  'elsu tran thien phi ho',
  'quillen nghich thien long de',
  'arum vu khuc than su',
  'liliana nguyet mi ly',
  'liliana tan nguyet mi ly',
  'ryoma samurai huyen thoai',
  'laville xa than tinh ve',
  'nakroth quan quan',
  'qi quan quan',
  'thorne quan quan',
  'krixi quan quan',
  'aoi quan quan',
  'keera quan quan',
  'trieu van huyet chien',
  'lu bo tu linh than tuong',
];

export const NOT_SS_EXCLUSION_PATTERNS = [
  'capheny echo',
  'violet echo',
  'veres echo',
  'yue echo',
  'bugcat',
  'con loc duong bien',
  's quang vinh',
  's -quang vinh',
  's - quang vinh',
  's-quang vinh',
  'quang vinh',
  'so su menh',
];

export const ANIME_VIP_PATTERNS = [
  'allain kirito',
  'allain hac kiem si',
  'hac kiem si kirito',
  'butterfly asuna',
  'butterfly stacia',
  'asuna tia chop',
  'huyet kiem si',
  'ichigo kurosaki',
  'byakuya kuchiki',
  'toshiro hitsugaya',
  'terrible tornado',
  'krixi tatsumaki',
  'errol genos',
  'ryoma ultraman',
  'florentino seven',
  'tanjiro kamado',
  'nezuko kamado',
  'zenitsu agatsuma',
  'yan tanjiro',
  'keera nezuko',
  'murad zenitsu',
  'eternal sailor moon',
  'sailor moon',
  'sailor chibi moon',
  'chibi moon',
  'tuxedo mask',
  'tuxedo mat na',
  'killua zoldyck',
  'nakroth killua',
  'kurapika',
  'gon freecss',
  'raz gon',
  'satoru gojo',
  'tulen gojo',
  'yuji itadori',
  'biron yuji',
  'nobara kugisaki',
  'violet nobara',
  'megumi fushiguro',
  'paine megumi',
  'edogawa conan',
  'yorn conan',
  'kaito kid',
  'hayate kaito',
  'kudo shinichi',
  'thorne shinichi',
  'rimuru tempest',
  'iggy rimuru',
  'milim nava',
  'qi milim',
  'nakroth levi',
  'levi ackerman',
  'aoi mikasa',
  'mikasa ackerman',
  'cresht eren',
  'eren jaeger',
  'billow okarun',
  'gildur jiji',
];

export const ANIME_NON_VIP_PATTERNS = [
  'veera x momo',
  'veera momo',
  'momo ayase',
  'gildur pasulol',
  'qi annie leonhart',
  'annie leonhart',
  'heino scout regiment',
  'scout regiment',
  'taara shion',
  'ilumia shuna',
  'zephys inosuke',
  'inosuke hashibira',
  'alice hoc vien diep phu',
  'kochou shinobu',
  'raz saitama',
  'saitama',
  'lindis shihakusho',
  'dong phuc shihakusho',
  'annette nu sinh trung hoc',
  'florentino hisoka',
  'amily ran mouri',
  'amily tham tu trung hoc',
  'krizzix cursed corpse',
  'telannas jujutsu sorcerer',
];

const SSS_BADGE_RE = /(?:^|[_\s/.-])sss\+?(?:[_\s/.-]|$)/;
const SS_BADGE_RE = /(?:^|[_\s/.-])ss\+?(?:[_\s/.-]|$)|label_ss_/;
const SPLUS_BADGE_RE =
  /(?:^|[_\s/.-])(?:splus|s_plus|s\+|t35|t4|t5|t6)(?:limited|directsale)?(?:[_\s/.-]|$)|label_(?:splus|s_limited|a_|rank|valentine|football|christmas|lny|hallween)/;

function stripLeadingWords(text, wordCount) {
  const tokens = String(text || '')
    .trim()
    .split(/\s+/);
  return tokens.length > wordCount ? tokens.slice(wordCount).join(' ') : '';
}

export function foldText(text) {
  const raw = String(text || '')
    .trim()
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
  const noMarks = raw.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  return noMarks
    .replace(/['’]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function canonicalizeHeroName(heroName) {
  const stripped = String(heroName || '')
    .trim()
    .replace(/\s+/g, ' ');
  const folded = foldText(stripped);
  return HERO_DISPLAY_CANONICAL[folded] || stripped;
}

function matchesAny(haystacks, patterns) {
  for (const hay of haystacks) {
    if (!hay) continue;
    for (const pat of patterns) {
      if (hay.includes(pat)) return true;
    }
  }
  return false;
}

export function formatSkinDisplayName(heroName, skinName) {
  const heroDisp = canonicalizeHeroName(heroName);
  const skinClean = String(skinName || '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!skinClean) return heroDisp;
  if (!heroDisp) return skinClean;

  const skinFolded = foldText(skinClean);
  const heroFolded = foldText(heroDisp);
  const aliases = HERO_PREFIX_ALIASES[heroFolded] || [heroFolded];

  for (const alias of aliases) {
    if (skinFolded === alias) return heroDisp;
    if (skinFolded.startsWith(alias)) {
      const restFolded = skinFolded.slice(alias.length);
      if (
        restFolded.startsWith(' ') ||
        restFolded.startsWith('-') ||
        restFolded.startsWith(':') ||
        restFolded.startsWith('x ')
      ) {
        if (alias === heroFolded || PRESERVE_RENAMED_PREFIXES.has(alias)) {
          return skinClean;
        }
        const aliasWords = alias.split(' ').length;
        const tail = stripLeadingWords(skinClean, aliasWords);
        return tail ? `${heroDisp} ${tail}` : skinClean;
      }
    }
  }
  return `${heroDisp} ${skinClean}`;
}

export function classifySkinFlags(
  heroName,
  skinName,
  {
    limitLabel = '',
    limitQualPic = '',
    limitLabelUrl = '',
    couponsPrice = 0,
    getPath = '',
    rankLimitType = 0,
  } = {}
) {
  const display = formatSkinDisplayName(heroName, skinName);
  const haystacks = [foldText(display), foldText(skinName)];
  const badgeBlob = [limitQualPic, limitLabel, limitLabelUrl].filter(Boolean).join(' ').toLowerCase();
  const lblFolded = foldText(`${limitLabel} ${getPath}`);

  const isNonVipAnime = matchesAny(haystacks, ANIME_NON_VIP_PATTERNS);
  const isAnimeVip = !isNonVipAnime && matchesAny(haystacks, ANIME_VIP_PATTERNS);
  const isAnime = isAnimeVip || isNonVipAnime;

  const hasSssBadge = SSS_BADGE_RE.test(badgeBlob) || lblFolded.includes('bac sss');
  const hasSsBadge = !hasSssBadge && SS_BADGE_RE.test(badgeBlob);
  const hasSplusBadge = SPLUS_BADGE_RE.test(badgeBlob);
  const isRank = rankLimitType > 0 || badgeBlob.includes('paiweisai') || haystacks[0].includes('quang vinh');

  const isSss = Boolean(
    hasSssBadge ||
      matchesAny(haystacks, SSS_SKIN_PATTERNS) ||
      (couponsPrice >= 2500 && !matchesAny(haystacks, NOT_SS_EXCLUSION_PATTERNS))
  );

  const excludedFromSs =
    isSss || isRank || isNonVipAnime || matchesAny(haystacks, NOT_SS_EXCLUSION_PATTERNS);
  const inSsTable = matchesAny(haystacks, SS_SKIN_PATTERNS);
  let isSs = false;
  if (!excludedFromSs) {
    if (hasSsBadge || inSsTable) {
      isSs = true;
    } else if (!hasSplusBadge && couponsPrice >= 599 && couponsPrice < 2500) {
      isSs = true;
    }
  }

  return {
    is_ss: isSs,
    is_sss: isSss,
    is_anime_vip: isAnimeVip,
    is_anime: isAnime,
  };
}
