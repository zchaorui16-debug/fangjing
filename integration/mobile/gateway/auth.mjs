import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const DAY = 86400000;
const digest = value => createHash('sha256').update(value).digest('hex');
function equal(left, right) {
  const a = Buffer.from(left || '');
  const b = Buffer.from(right || '');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Persistent device sessions. Storage contains hashes and display metadata only. */
export function registerAuth(app, { token, storagePath, origins, secureCookies = true, now = Date.now }) {
  if (typeof token !== 'string' || token.length < 32 || !path.isAbsolute(storagePath) || !Array.isArray(origins)) {
    throw new Error('Explicit authentication configuration required');
  }
  mkdirSync(path.dirname(storagePath), { recursive: true });
  const db = new DatabaseSync(storagePath);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS auth_meta(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE IF NOT EXISTS device_sessions(
      id TEXT PRIMARY KEY,tokenHash TEXT UNIQUE,previousHash TEXT,previousUntil INTEGER,
      createdAt INTEGER,lastSeenAt INTEGER,expiresAt INTEGER,absoluteExpiresAt INTEGER,
      rotatedAt INTEGER,revokedAt INTEGER,deviceName TEXT);
    CREATE INDEX IF NOT EXISTS auth_previous_token ON device_sessions(previousHash);`);
  if (!db.prepare('PRAGMA table_info(device_sessions)').all().some(column => column.name === 'rotationPending')) {
    db.exec('ALTER TABLE device_sessions ADD COLUMN rotationPending INTEGER');
  }
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = work(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  transaction(() => {
    const fingerprint = digest(token);
    const saved = db.prepare("SELECT value FROM auth_meta WHERE key='credentialFingerprint'").get();
    if (saved && saved.value !== fingerprint) db.prepare('UPDATE device_sessions SET revokedAt=? WHERE revokedAt IS NULL').run(now());
    db.prepare("INSERT INTO auth_meta VALUES('credentialFingerprint',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(fingerprint);
  });
  const cookieName = secureCookies ? '__Host-fj_session' : 'fj_session';
  const allowedOrigins = new Set(origins);
  const attempts = new Map();
  app.decorateRequest('auth', null);
  app.addHook('onClose', async () => db.close());

  function setCookie(response, value, expiresAt) {
    const lifetime = Math.max(0, Math.floor((expiresAt - now()) / 1000));
    response.header('Set-Cookie', `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${lifetime}; Expires=${new Date(expiresAt).toUTCString()}${secureCookies ? '; Secure' : ''}`);
  }
  function clearCookie(response) { setCookie(response, '', 0); }
  function cookie(request) {
    const values = String(request.headers.cookie || '').split(';').map(part => part.trim())
      .filter(part => part.startsWith(`${cookieName}=`)).map(part => part.slice(cookieName.length + 1));
    return values.length === 1 && /^[A-Za-z0-9_-]{43}$/.test(values[0]) ? values[0] : null;
  }
  function validOrigin(request) { return allowedOrigins.has(request.headers.origin); }
  function csrf(deviceId) { return createHmac('sha256', token).update(`memorymap-csrf-v1\0${deviceId}`).digest('hex'); }
  function sessionValue(deviceId, rotatedAt) {
    return createHmac('sha256', token).update(`memorymap-device-token-v1\0${deviceId}\0${rotatedAt}`).digest('base64url');
  }
  function unavailable(response) { return response.code(503).send({ error: 'auth_unavailable' }); }
  function resolve(request, response) {
    if (request.headers.authorization) {
      if (!equal(request.headers.authorization, `Bearer ${token}`)) return { error: 'unauthorized' };
      return { kind: 'bearer' };
    }
    const value = cookie(request);
    if (!value) return { error: 'session_invalid' };
    const hashed = digest(value);
    const timestamp = now();
    const row = db.prepare('SELECT * FROM device_sessions WHERE tokenHash=? OR (previousHash=? AND previousUntil>?)').get(hashed, hashed, timestamp);
    if (!row) return { error: 'session_invalid' };
    if (row.revokedAt !== null) return { error: 'session_revoked' };
    if (timestamp >= row.expiresAt || timestamp >= row.absoluteExpiresAt) return { error: 'session_expired' };
    if (timestamp - row.lastSeenAt > 60000) db.prepare('UPDATE device_sessions SET lastSeenAt=? WHERE id=?').run(timestamp, row.id);
    return { kind: 'cookie', deviceId: row.id, value, row, previous: row.tokenHash !== hashed };
  }
  function authorize(request, response) {
    try {
      const auth = resolve(request, response);
      if (auth.error) return response.code(401).send({ authenticated: false, error: auth.error });
      if (auth.kind === 'cookie' && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        if (!validOrigin(request) || !equal(request.headers['x-csrf-token'], csrf(auth.deviceId))) {
          return response.code(403).send({ error: 'csrf_rejected' });
        }
      }
      if (auth.kind === 'cookie' && !auth.previous && auth.row.rotationPending === 1) {
        db.prepare('UPDATE device_sessions SET rotationPending=0,previousUntil=MIN(previousUntil,?) WHERE id=? AND tokenHash=? AND rotationPending=1')
          .run(now() + 60000, auth.deviceId, digest(auth.value));
      }
      request.auth = auth;
    } catch { return unavailable(response); }
  }
  async function authenticate(request, response) {
    const pathname = request.url.split('?')[0];
    if (!pathname.startsWith('/v1/') && !pathname.startsWith('/dev/')) return;
    if (pathname === '/v1/auth/login' || pathname === '/v1/auth/session') return;
    return authorize(request, response);
  }
  function protectedHandler(handler) {
    return async (request, response) => {
      if (!request.auth) { const rejected = authorize(request, response); if (response.sent) return rejected; }
      try { return await handler(request, response); }
      catch (error) {
        if (error.authError) return response.code(401).send({ authenticated: false, error: error.authError });
        return unavailable(response);
      }
    };
  }

  app.post('/v1/auth/login', { schema: { body: { type: 'object', additionalProperties: false, required: ['credential'],
    properties: { credential: { type: 'string', minLength: 1, maxLength: 512 }, deviceName: { type: 'string', maxLength: 80 } } } } }, async (request, response) => {
    response.header('Cache-Control', 'no-store');
    if (!validOrigin(request)) return response.code(403).send({ error: 'origin_rejected' });
    const timestamp = now();
    for (const [ip, value] of attempts) if (timestamp - value.start >= 600000) attempts.delete(ip);
    const bucket = attempts.get(request.ip) || { start: timestamp, count: 0 };
    bucket.count++;
    attempts.set(request.ip, bucket);
    if (bucket.count > 10) return response.code(429).send({ error: 'login_rate_limited' });
    if (!equal(request.body.credential, token)) return response.code(401).send({ error: 'invalid_credential' });
    try {
      const id = randomBytes(16).toString('hex');
      const value = sessionValue(id, timestamp);
      const expiresAt = timestamp + 30 * DAY;
      const absoluteExpiresAt = timestamp + 90 * DAY;
      const deviceName = (request.body.deviceName || request.headers['user-agent'] || '个人设备').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80);
      db.prepare('INSERT INTO device_sessions(id,tokenHash,previousHash,previousUntil,createdAt,lastSeenAt,expiresAt,absoluteExpiresAt,rotatedAt,revokedAt,deviceName,rotationPending) VALUES(?,?,NULL,0,?,?,?,?,?,NULL,?,0)')
        .run(id, digest(value), timestamp, timestamp, expiresAt, absoluteExpiresAt, timestamp, deviceName);
      setCookie(response, value, expiresAt);
      return { authenticated: true, deviceId: id, csrfToken: csrf(id), expiresAt, absoluteExpiresAt };
    } catch { return unavailable(response); }
  });

  app.get('/v1/auth/session', protectedHandler((request, response) => {
    response.header('Cache-Control', 'no-store');
    const auth = request.auth;
    if (auth.kind === 'bearer') return { authenticated: true, deviceId: null, csrfToken: null, expiresAt: null };
    let row = auth.row;
    let cookieValue;
    if (auth.previous || now() - row.rotatedAt >= DAY) {
      const refreshed = transaction(() => {
        const current = db.prepare('SELECT * FROM device_sessions WHERE id=?').get(auth.deviceId);
        if (!current || current.revokedAt !== null || now() >= current.expiresAt || now() >= current.absoluteExpiresAt) {
          const error = new Error('Session changed during renewal');
          error.authError = 'session_invalid';
          throw error;
        }
        if (current.tokenHash !== digest(auth.value)) {
          if (current.previousHash !== digest(auth.value) || current.previousUntil <= now()) {
            const error = new Error('Session changed during recovery');
            error.authError = 'session_invalid';
            throw error;
          }
          // NULL marks pre-upgrade random tokens whose plaintext cannot be recovered.
          if (current.rotationPending === null) return { row: current };
          const replacement = sessionValue(current.id, current.rotatedAt);
          if (!equal(digest(replacement), current.tokenHash)) throw new Error('Session derivation mismatch');
          return { row: current, cookieValue: replacement };
        }
        const timestamp = now();
        const replacement = sessionValue(current.id, timestamp);
        db.prepare('UPDATE device_sessions SET tokenHash=?,previousHash=?,previousUntil=?,rotatedAt=?,expiresAt=?,rotationPending=1 WHERE id=?')
          .run(digest(replacement), current.tokenHash, current.expiresAt, timestamp, Math.min(timestamp + 30 * DAY, current.absoluteExpiresAt), current.id);
        return { row: db.prepare('SELECT * FROM device_sessions WHERE id=?').get(current.id), cookieValue: replacement };
      });
      row = refreshed.row;
      cookieValue = refreshed.cookieValue;
      if (cookieValue) setCookie(response, cookieValue, row.expiresAt);
    }
    return { authenticated: true, deviceId: row.id, csrfToken: csrf(row.id), expiresAt: row.expiresAt,
      absoluteExpiresAt: row.absoluteExpiresAt };
  }));

  app.post('/v1/auth/logout', protectedHandler((request, response) => {
    if (request.auth.deviceId) db.prepare('UPDATE device_sessions SET revokedAt=? WHERE id=?').run(now(), request.auth.deviceId);
    clearCookie(response);
    return { authenticated: false };
  }));
  app.get('/v1/auth/devices', protectedHandler(request => ({ devices: db.prepare(
    'SELECT id,deviceName,createdAt,lastSeenAt,expiresAt,absoluteExpiresAt FROM device_sessions WHERE revokedAt IS NULL AND expiresAt>? AND absoluteExpiresAt>? ORDER BY lastSeenAt DESC')
    .all(now(), now()).map(row => ({ ...row, current: row.id === request.auth.deviceId })) })));
  app.post('/v1/auth/devices/:id/revoke', protectedHandler((request, response) => {
    const result = db.prepare('UPDATE device_sessions SET revokedAt=? WHERE id=? AND revokedAt IS NULL').run(now(), request.params.id);
    if (!result.changes) return response.code(404).send({ error: 'device_not_found' });
    if (request.params.id === request.auth.deviceId) clearCookie(response);
    return { revoked: true };
  }));
  app.post('/v1/auth/logout-all', protectedHandler((request, response) => {
    db.prepare('UPDATE device_sessions SET revokedAt=? WHERE revokedAt IS NULL').run(now());
    clearCookie(response);
    return { authenticated: false, revokedAll: true };
  }));
  return { authenticate, cookieName };
}
