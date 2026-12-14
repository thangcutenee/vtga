const SESSION_CACHE_TTL_MS = 2500;
const SESSION_CACHE_MAX = 2000;

const sessionCache = new Map();

export function buildSessionUserObject(userFields, tokHash, reauthAt) {
  const userObj = {
    id: userFields.id,
    email: userFields.email,
    role: userFields.role,
    status: userFields.status || 'active',
    created_at: userFields.created_at,
    last_login_at: userFields.last_login_at || '',
    password_changed_at: userFields.password_changed_at || '',
  };
  Object.defineProperty(userObj, '_session', {
    value: {
      hash: tokHash,
      reauth_at: reauthAt || '',
    },
    enumerable: false,
    writable: true,
    configurable: true,
  });
  return userObj;
}

export function getCachedSession(tokHash, nowMs, nowStr) {
  const entry = sessionCache.get(tokHash);
  if (!entry) return null;
  if (nowMs - entry.cachedAtMs > SESSION_CACHE_TTL_MS || entry.expiresAt < nowStr) {
    sessionCache.delete(tokHash);
    return null;
  }
  sessionCache.delete(tokHash);
  sessionCache.set(tokHash, entry);
  return entry;
}

export function setCachedSession(tokHash, { user, reauthAt, expiresAt, lastSeenMs }, nowMs) {
  if (!user || (user.status && user.status !== 'active')) {
    sessionCache.delete(tokHash);
    return;
  }
  sessionCache.delete(tokHash);
  sessionCache.set(tokHash, {
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      status: user.status || 'active',
      created_at: user.created_at,
      last_login_at: user.last_login_at || '',
      password_changed_at: user.password_changed_at || '',
    },
    hash: tokHash,
    reauthAt: reauthAt || '',
    expiresAt,
    lastSeenMs,
    cachedAtMs: nowMs,
  });
  while (sessionCache.size > SESSION_CACHE_MAX) {
    const oldestKey = sessionCache.keys().next().value;
    sessionCache.delete(oldestKey);
  }
}

export function touchCachedSessionLastSeen(tokHash, lastSeenMs) {
  const entry = sessionCache.get(tokHash);
  if (entry) {
    entry.lastSeenMs = lastSeenMs;
  }
}

export function invalidateSessionCache() {
  sessionCache.clear();
}
