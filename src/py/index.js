import fs from 'node:fs';
import path from 'node:path';

/**
 * Python banker's rounding: round(2.5) === 2, round(3.5) === 4.
 * Supports optional ndigits.
 */
export function pyRound(x, ndigits = 0) {
  const factor = ndigits ? 10 ** ndigits : 1;
  const scaled = x * factor;
  const fl = Math.floor(scaled);
  const diff = scaled - fl;
  let r;
  if (Math.abs(diff - 0.5) < 1e-12) {
    r = fl % 2 === 0 ? fl : fl + 1;
  } else {
    r = Math.round(scaled);
  }
  return ndigits ? r / factor : r;
}

/** Python int(x): truncates toward 0. */
export function pyInt(x) {
  return Math.trunc(x);
}

/** Python a // b: floor division. */
export function floorDiv(a, b) {
  if (b === 0) throw new RangeError('ZeroDivisionError: integer division or modulo by zero');
  return Math.floor(a / b);
}

/** Python a % b: Euclidean modulo with sign of divisor b. */
export function pyMod(a, b) {
  if (b === 0) throw new RangeError('ZeroDivisionError: integer modulo by zero');
  return ((a % b) + b) % b;
}

/**
 * Exact port of Python difflib.SequenceMatcher(None, a, b).ratio()
 * including popular-element heuristic (autojunk=True, len(b) >= 200).
 */
export class SequenceMatcher {
  constructor(a = '', b = '', autojunk = true) {
    this.a = a;
    this.b = b;
    this.autojunk = autojunk;
    this.matchingBlocks = null;
    this.b2j = new Map();
    this.bpopular = new Set();
    this._chainB();
  }

  _chainB() {
    const b = this.b;
    const b2j = this.b2j;
    b2j.clear();
    for (let i = 0; i < b.length; i++) {
      const elt = b[i];
      let indices = b2j.get(elt);
      if (!indices) {
        indices = [];
        b2j.set(elt, indices);
      }
      indices.push(i);
    }

    const popular = this.bpopular;
    popular.clear();
    const n = b.length;
    if (this.autojunk && n >= 200) {
      const ntest = Math.floor(n / 100) + 1;
      for (const [elt, idxs] of b2j.entries()) {
        if (idxs.length > ntest) {
          popular.add(elt);
        }
      }
      for (const elt of popular) {
        b2j.delete(elt);
      }
    }
  }

  findLongestMatch(alo = 0, ahi = this.a.length, blo = 0, bhi = this.b.length) {
    const a = this.a;
    const b = this.b;
    const b2j = this.b2j;
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;

    let j2len = new Map();
    for (let i = alo; i < ahi; i++) {
      const newj2len = new Map();
      const idxs = b2j.get(a[i]);
      if (idxs) {
        for (let idx = 0; idx < idxs.length; idx++) {
          const j = idxs[idx];
          if (j < blo) continue;
          if (j >= bhi) break;
          const k = (j2len.get(j - 1) || 0) + 1;
          newj2len.set(j, k);
          if (k > bestsize) {
            besti = i - k + 1;
            bestj = j - k + 1;
            bestsize = k;
          }
        }
      }
      j2len = newj2len;
    }

    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
      besti--;
      bestj--;
      bestsize++;
    }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) {
      bestsize++;
    }

    return [besti, bestj, bestsize];
  }

  getMatchingBlocks() {
    if (this.matchingBlocks !== null) return this.matchingBlocks;
    const la = this.a.length;
    const lb = this.b.length;
    const queue = [[0, la, 0, lb]];
    const matchingBlocks = [];

    while (queue.length > 0) {
      const [alo, ahi, blo, bhi] = queue.pop();
      const [i, j, k] = this.findLongestMatch(alo, ahi, blo, bhi);
      if (k > 0) {
        matchingBlocks.push([i, j, k]);
        if (alo < i && blo < j) {
          queue.push([alo, i, blo, j]);
        }
        if (i + k < ahi && j + k < bhi) {
          queue.push([i + k, ahi, j + k, bhi]);
        }
      }
    }

    matchingBlocks.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);

    let i1 = 0;
    let j1 = 0;
    let k1 = 0;
    const nonAdjacent = [];
    for (const [i2, j2, k2] of matchingBlocks) {
      if (i1 + k1 === i2 && j1 + k1 === j2) {
        k1 += k2;
      } else {
        if (k1 > 0) nonAdjacent.push([i1, j1, k1]);
        i1 = i2;
        j1 = j2;
        k1 = k2;
      }
    }
    if (k1 > 0) nonAdjacent.push([i1, j1, k1]);
    nonAdjacent.push([la, lb, 0]);
    this.matchingBlocks = nonAdjacent;
    return nonAdjacent;
  }

  ratio() {
    const matches = this.getMatchingBlocks().reduce((acc, b) => acc + b[2], 0);
    const total = this.a.length + this.b.length;
    return total ? (2.0 * matches) / total : 1.0;
  }
}

export function sequenceMatcherRatio(a, b) {
  return new SequenceMatcher(a, b).ratio();
}

/**
 * Strip Vietnamese diacritics matching Python unicodedata.normalize('NFD', s) + đ/Đ -> d.
 */
export function stripVietnameseDiacritics(s) {
  return String(s || '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Atomic JSON writer matching Python _write_json_atomic.
 */
export function writeJsonAtomic(filePath, obj, indent = 2) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp';
  const text = indent === null ? JSON.stringify(obj) : JSON.stringify(obj, null, indent);
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, filePath);
}
