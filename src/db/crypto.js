import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { timingSafeEqualStr } from '../http/security.js';

const pbkdf2Async = promisify(crypto.pbkdf2);

export const PBKDF2_ITERATIONS = 600_000;
export const LEGACY_PBKDF2_ITERATIONS = 120_000;
export const DUMMY_PBKDF2_SALT = '00112233445566778899aabbccddeeff';

export function hashPassword(raw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const dk = crypto.pbkdf2Sync(String(raw), salt, PBKDF2_ITERATIONS, 32, 'sha256').toString('hex');
  return `pbkdf2$${PBKDF2_ITERATIONS}$${salt}$${dk}`;
}

export async function hashPasswordAsync(raw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const dk = (await pbkdf2Async(String(raw), salt, PBKDF2_ITERATIONS, 32, 'sha256')).toString('hex');
  return `pbkdf2$${PBKDF2_ITERATIONS}$${salt}$${dk}`;
}

export function isPlaintextStoredPassword(stored) {
  return Boolean(stored) && !String(stored).startsWith('pbkdf2$');
}

export function needsPasswordRehash(stored) {
  return !String(stored || '').startsWith(`pbkdf2$${PBKDF2_ITERATIONS}$`);
}

function parsePbkdf2Parts(stored) {
  const s = String(stored);
  const parts = s.split('$');
  if (parts.length === 4) {
    const [, iterStr, salt, expected] = parts;
    const iters = Number.parseInt(iterStr, 10);
    if (!Number.isFinite(iters) || iters < 10_000 || iters > 5_000_000 || !salt || !expected) {
      return null;
    }
    return { iters, salt, expected };
  }
  if (parts.length === 3) {
    const [, salt, expected] = parts;
    if (!salt || !expected) return null;
    return { iters: LEGACY_PBKDF2_ITERATIONS, salt, expected };
  }
  return null;
}

export function verifyPassword(raw, stored) {
  if (!stored) return false;
  const s = String(stored);
  if (s.startsWith('pbkdf2$')) {
    const parsed = parsePbkdf2Parts(s);
    if (!parsed) return false;
    const dk = crypto.pbkdf2Sync(String(raw), parsed.salt, parsed.iters, 32, 'sha256').toString('hex');
    return timingSafeEqualStr(dk, parsed.expected);
  }
  // Legacy plaintext fallback (rehashed automatically on login in authenticateUserDetailed*)
  return timingSafeEqualStr(String(raw), s);
}

export async function verifyPasswordAsync(raw, stored) {
  if (!stored) return false;
  const s = String(stored);
  if (s.startsWith('pbkdf2$')) {
    const parsed = parsePbkdf2Parts(s);
    if (!parsed) return false;
    const dk = (await pbkdf2Async(String(raw), parsed.salt, parsed.iters, 32, 'sha256')).toString('hex');
    return timingSafeEqualStr(dk, parsed.expected);
  }
  return timingSafeEqualStr(String(raw), s);
}

export function equalizeMissingUserTimingSync(rawPw) {
  crypto.pbkdf2Sync(String(rawPw), DUMMY_PBKDF2_SALT, PBKDF2_ITERATIONS, 32, 'sha256');
}

export async function equalizeMissingUserTimingAsync(rawPw) {
  await pbkdf2Async(String(rawPw), DUMMY_PBKDF2_SALT, PBKDF2_ITERATIONS, 32, 'sha256');
}
