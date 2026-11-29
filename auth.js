import crypto from 'node:crypto';
import { q, isDbEnabled } from './db.js';

const SESSION_SECRET = process.env.SESSION_SECRET || process.env.JWT_SECRET || 'dev-session-secret-change-me';

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [saltHex, hashHex] = String(stored).split(':');
  if (!saltHex || !hashHex) return false;
  const salt = Buffer.from(saltHex, 'hex');
  const hash = Buffer.from(hashHex, 'hex');
  const calc = crypto.scryptSync(password, salt, 64);
  if (calc.length !== hash.length) return false;
  return crypto.timingSafeEqual(calc, hash);
}

export function signSession(userId) {
  const payload = JSON.stringify({ uid: userId, exp: Date.now() + 7 * 24 * 60 * 60 * 1000 });
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  return `${b64url(payload)}.${sig}`;
}

export function verifySession(token) {
  if (!token || typeof token !== 'string') return null;
  const [p, sig] = token.split('.');
  if (!p || !sig) return null;
  let payload;
  try { payload = Buffer.from(p.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { return null; }
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'))) return null;
  try {
    const obj = JSON.parse(payload);
    if (!obj.exp || Date.now() > obj.exp) return null;
    return obj.uid;
  } catch { return null; }
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function pkceVerify(verifier, challenge, method) {
  if (method === 'S256' || !method) {
    const h = crypto.createHash('sha256').update(verifier).digest();
    return b64url(h) === challenge;
  }
  if (method === 'plain') return verifier === challenge;
  return false;
}

export async function findUserById(id) {
  if (!isDbEnabled()) return null;
  const rows = await q('SELECT id, username, email, created_at FROM users WHERE id = ?', [id]);
  return rows[0] || null;
}

export async function findUserByUsername(username) {
  if (!isDbEnabled()) return null;
  const rows = await q('SELECT * FROM users WHERE username = ?', [username]);
  return rows[0] || null;
}

export async function createUser(username, email, password) {
  if (!isDbEnabled()) throw new Error('Database not configured');
  const hash = hashPassword(password);
  const res = await q('INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)', [username, email || null, hash]);
  return res.insertId;
}

export async function createOauthClient(redirectUris) {
  if (!isDbEnabled()) throw new Error('Database not configured');
  const clientId = randomToken(16);
  const clientSecret = randomToken(32);
  await q('INSERT INTO oauth_clients (client_id, client_secret, redirect_uris) VALUES (?, ?, ?)', [clientId, clientSecret, JSON.stringify(redirectUris || [])]);
  return { client_id: clientId, client_secret: clientSecret, redirect_uris: redirectUris || [] };
}

export async function findOauthClient(clientId) {
  if (!isDbEnabled()) return null;
  const rows = await q('SELECT * FROM oauth_clients WHERE client_id = ?', [clientId]);
  const c = rows[0];
  if (!c) return null;
  try { c.redirect_uris = typeof c.redirect_uris === 'string' ? JSON.parse(c.redirect_uris) : c.redirect_uris; } catch {}
  return c;
}

export async function resolveUserByAccessToken(token) {
  if (!isDbEnabled() || !token) return null;
  const rows = await q('SELECT user_id, expires_at FROM oauth_tokens WHERE access_token = ?', [token]);
  const t = rows[0];
  if (!t) return null;
  if (new Date(t.expires_at).getTime() < Date.now()) return null;
  return findUserById(t.user_id);
}

export function parseCookies(req) {
  const h = req.headers?.cookie || '';
  const out = {};
  h.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx < 0) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  });
  return out;
}

export function setSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === 'production';
  res.set('Set-Cookie', `session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax${secure ? '; Secure' : ''}; Max-Age=${7 * 24 * 60 * 60}`);
}

export function clearSessionCookie(res) {
  res.set('Set-Cookie', 'session=; HttpOnly; Path=/; Max-Age=0');
}