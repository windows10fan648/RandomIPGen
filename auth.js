import crypto from 'node:crypto';
import { deleteRows, getSupabaseAnonKey, getSupabaseUrl, insertRow, selectRows, updateRows } from './db.js';

function supabaseHeaders(accessToken) {
  const key = getSupabaseAnonKey();
  if (!getSupabaseUrl() || !key) throw new Error('Supabase Auth is not configured.');
  return {
    apikey: key,
    Authorization: `Bearer ${accessToken || key}`,
    'Content-Type': 'application/json',
  };
}

async function authRequest(path, { method = 'GET', body, accessToken } = {}) {
  const response = await fetch(`${getSupabaseUrl()}/auth/v1${path}`, {
    method,
    headers: supabaseHeaders(accessToken),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.msg || data.message || data.error_description || data.error || `Supabase Auth returned ${response.status}.`);
    error.status = response.status;
    error.code = data.code || data.error_code || data.error;
    throw error;
  }
  return data;
}

export async function createConfirmedUser(email, password, username) {
  const adminKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!getSupabaseUrl() || !adminKey) throw new Error('Supabase Auth admin access is not configured.');
  const response = await fetch(`${getSupabaseUrl()}/auth/v1/admin/users`, {
    method: 'POST',
    headers: {
      apikey: adminKey,
      Authorization: `Bearer ${adminKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { username } }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.msg || data.message || data.error_description || data.error || `Supabase Auth returned ${response.status}.`);
    error.status = response.status;
    error.code = data.code || data.error_code || data.error;
    throw error;
  }
  return data.user || data;
}

export function signIn(email, password) {
  return authRequest('/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
}

export function refreshSession(refreshToken) {
  return authRequest('/token?grant_type=refresh_token', {
    method: 'POST',
    body: { refresh_token: refreshToken },
  });
}

export function signOut(accessToken) {
  return authRequest('/logout?scope=local', { method: 'POST', accessToken });
}

export function getAuthUser(accessToken) {
  return authRequest('/user', { accessToken });
}

export async function getAdminUserById(id) {
  const url = `${getSupabaseUrl()}/auth/v1/admin/users/${encodeURIComponent(id)}`;
  const response = await fetch(url, {
    headers: {
      apikey: process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '',
      Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || ''}`,
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || `Supabase user lookup failed (${response.status}).`);
  return data.user || data;
}

export function toPublicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.user_metadata?.username || user.email?.split('@')[0] || null,
    email: user.email || null,
    created_at: user.created_at || null,
  };
}

export async function resolveUserByAccessToken(token) {
  if (!token) return null;
  try {
    const user = await getAuthUser(token);
    return { ...toPublicUser(user), accessToken: token };
  } catch {
    const rows = await selectRows('oauth_tokens', {
      select: 'user_id,expires_at',
      access_token: `eq.${token}`,
      limit: '1',
    }, { admin: true }).catch(() => []);
    const row = rows[0];
    if (!row || new Date(row.expires_at).getTime() < Date.now()) return null;
    const user = await getAdminUserById(row.user_id).catch(() => null);
    return user ? { ...toPublicUser(user), accessToken: null } : null;
  }
}

export async function createOauthClient(redirectUris) {
  const client = {
    client_id: randomToken(16),
    client_secret: randomToken(32),
    redirect_uris: Array.isArray(redirectUris) ? redirectUris : [],
  };
  await insertRow('oauth_clients', {
    client_id: client.client_id,
    client_secret: client.client_secret,
    redirect_uris: client.redirect_uris,
  }, { admin: true });
  return client;
}

export async function findOauthClient(clientId) {
  if (typeof clientId !== 'string' || !clientId) return null;
  const rows = await selectRows('oauth_clients', {
    select: 'client_id,client_secret,redirect_uris',
    client_id: `eq.${clientId}`,
    limit: '1',
  }, { admin: true });
  return rows[0] || null;
}

export async function createOauthCode(codeData) {
  return insertRow('oauth_codes', codeData, { admin: true });
}

export async function findOauthCode(code) {
  if (typeof code !== 'string' || !code) return null;
  const rows = await selectRows('oauth_codes', {
    select: '*',
    code: `eq.${code}`,
    used: 'eq.false',
    limit: '1',
  }, { admin: true });
  return rows[0] || null;
}

export async function consumeOauthCode(code) {
  if (typeof code !== 'string' || !code) return null;
  const rows = await updateRows('oauth_codes', { code: `eq.${code}`, used: 'eq.false' }, { used: true }, { admin: true });
  return rows[0] || null;
}

export async function createOauthToken(tokenData) {
  return insertRow('oauth_tokens', tokenData, { admin: true });
}

export async function findOauthTokenByRefreshToken(refreshToken) {
  if (typeof refreshToken !== 'string' || !refreshToken) return null;
  const rows = await selectRows('oauth_tokens', {
    select: '*',
    refresh_token: `eq.${refreshToken}`,
    limit: '1',
  }, { admin: true });
  return rows[0] || null;
}

export async function deleteOauthTokenByRefreshToken(refreshToken) {
  if (typeof refreshToken !== 'string' || !refreshToken) return null;
  const rows = await deleteRows('oauth_tokens', { refresh_token: `eq.${refreshToken}` }, { admin: true });
  return rows[0] || null;
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function pkceVerify(verifier, challenge, method) {
  if (method === 'S256' || !method) {
    const hash = crypto.createHash('sha256').update(verifier || '').digest();
    return b64url(hash) === challenge;
  }
  if (method === 'plain') return verifier === challenge;
  return false;
}

function b64url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const cookies = {};
  header.split(';').forEach((part) => {
    const index = part.indexOf('=');
    if (index < 0) return;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try { cookies[key] = decodeURIComponent(value); } catch { cookies[key] = value; }
  });
  return cookies;
}

function isHttpsRequest(req) {
  if (!req) return process.env.NODE_ENV === 'production';
  if (req.secure) return true;
  const proto = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function cookieSecurityAttrs(req) {
  return isHttpsRequest(req) ? 'SameSite=None; Secure' : 'SameSite=Lax';
}

export function setSessionCookies(res, session, req = res?.req) {
  const attrs = cookieSecurityAttrs(req);
  const accessAge = Math.max(60, Number(session.expires_in) || 3600);
  const refreshAge = 60 * 60 * 24 * 30;
  res.append('Set-Cookie', `session=${encodeURIComponent(session.access_token)}; HttpOnly; Path=/; ${attrs}; Max-Age=${accessAge}`);
  res.append('Set-Cookie', `refresh_token=${encodeURIComponent(session.refresh_token)}; HttpOnly; Path=/; ${attrs}; Max-Age=${refreshAge}`);
}

export function clearSessionCookies(res, req = res?.req) {
  const attrs = cookieSecurityAttrs(req);
  res.append('Set-Cookie', `session=; HttpOnly; Path=/; ${attrs}; Max-Age=0`);
  res.append('Set-Cookie', `refresh_token=; HttpOnly; Path=/; ${attrs}; Max-Age=0`);
}

export async function getCurrentUser(req, res) {
  const cookies = parseCookies(req);
  if (cookies.session) {
    try { return await getAuthUser(cookies.session); } catch {}
  }
  if (!cookies.refresh_token) return null;
  try {
    const session = await refreshSession(cookies.refresh_token);
    setSessionCookies(res, session, req);
    return session.user || await getAuthUser(session.access_token);
  } catch {
    clearSessionCookies(res, req);
    return null;
  }
}
