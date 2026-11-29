function supabaseUrl() {
  return (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
}

function supabaseAnonKey() {
  return process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || '';
}

function supabaseServiceKey() {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
}

export function isDbEnabled() {
  return Boolean(supabaseUrl() && supabaseAnonKey() && supabaseServiceKey());
}

function assertConfigured() {
  if (!isDbEnabled()) throw new Error('Supabase is not configured for server-side account storage.');
}

async function request(path, { method = 'GET', query = {}, body, admin = false, accessToken, prefer } = {}) {
  assertConfigured();
  const key = admin ? supabaseServiceKey() : supabaseAnonKey();
  const url = new URL(`${supabaseUrl()}${path}`);
  Object.entries(query).forEach(([name, value]) => {
    if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
  });
  const headers = {
    apikey: key,
    Authorization: `Bearer ${admin ? supabaseServiceKey() : (accessToken || supabaseAnonKey())}`,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const error = new Error(data?.message || data?.error_description || data?.details || `Supabase request failed (${response.status}).`);
    error.status = response.status;
    error.code = data?.code || data?.error;
    throw error;
  }
  return data;
}

export function selectRows(table, query = {}, options = {}) {
  return request(`/rest/v1/${table}`, { query: { select: '*', ...query }, ...options });
}

export function insertRow(table, body, options = {}) {
  return request(`/rest/v1/${table}`, { method: 'POST', body, prefer: 'return=representation', ...options });
}

export function updateRows(table, query, body, options = {}) {
  return request(`/rest/v1/${table}`, { method: 'PATCH', query, body, prefer: 'return=representation', ...options });
}

export function deleteRows(table, query, options = {}) {
  return request(`/rest/v1/${table}`, { method: 'DELETE', query, prefer: 'return=representation', ...options });
}

export function upsertRow(table, body, conflictColumn, options = {}) {
  return request(`/rest/v1/${table}`, {
    method: 'POST',
    query: { on_conflict: conflictColumn },
    body,
    prefer: 'resolution=merge-duplicates,return=representation',
    ...options,
  });
}

export function getSupabaseUrl() {
  return supabaseUrl();
}

export function getSupabaseAnonKey() {
  return supabaseAnonKey();
}

export async function saveUserHistory(userId, version, rangeName, addresses) {
  return insertRow('ip_history', {
    user_id: userId,
    version,
    range_name: rangeName,
    addresses,
  }, { admin: true });
}

export function listUserHistory(userId) {
  return selectRows('ip_history', {
    select: 'id,version,range_name,addresses,created_at',
    user_id: `eq.${userId}`,
    order: 'created_at.desc',
    limit: '100',
  }, { admin: true });
}

export function deleteUserHistory(userId, ids) {
  return deleteRows('ip_history', {
    user_id: `eq.${userId}`,
    id: `in.(${ids.join(',')})`,
  }, { admin: true });
}

export async function getUserPreferences(userId) {
  const rows = await selectRows('user_preferences', {
    select: 'theme,default_version,default_range',
    user_id: `eq.${userId}`,
    limit: '1',
  }, { admin: true });
  return rows[0] || null;
}

export function saveUserPreferences(userId, preferences) {
  return upsertRow('user_preferences', {
    user_id: userId,
    ...preferences,
    updated_at: new Date().toISOString(),
  }, 'user_id', { admin: true });
}
