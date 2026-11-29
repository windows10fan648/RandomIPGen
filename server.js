import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { generateAddresses, isValidVersion, isValidCount, isValidRange, allowedRanges } from './generator.js';
import { handleMcpRequest } from './mcp.js';
import { initDb, isDbEnabled, q } from './db.js';
import * as auth from './auth.js';

dotenv.config();

initDb().catch((e) => console.error('DB init failed:', e.message));

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();

// Vercel runs behind a proxy; trust it for correct client IPs / rate limiting
app.set('trust proxy', 1);

// Simple in-memory rate limiter: 30 requests per minute per IP
const RATE_LIMIT = 100;
const RATE_WINDOW_MS = 60 * 1000;
const rateBuckets = new Map();

function rateLimiter(req, res, next) {
  const key = req.ip || req.socket?.remoteAddress || 'unknown';
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start >= RATE_WINDOW_MS) {
    bucket = { start: now, count: 0 };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > RATE_LIMIT) {
    const retryAfter = Math.ceil((bucket.start + RATE_WINDOW_MS - now) / 1000);
    res.set('Retry-After', String(retryAfter));
    res.set('Cache-Control', 'no-store');
    return res.status(429).json({
      success: false,
      error: 'Too many requests. Please wait 1 minute for the rate limit to reset.',
    });
  }
  next();
}

// Periodic cleanup to avoid unbounded memory growth
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets) {
    if (now - bucket.start >= RATE_WINDOW_MS) rateBuckets.delete(key);
  }
}, RATE_WINDOW_MS).unref();

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.json({ limit: '10kb' }));
app.use(express.urlencoded({ extended: true }));

// Static assets (used for local development; Vercel serves public/ directly)
app.use(express.static(path.join(__dirname, 'public')));

// Basic security headers
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  next();
});

function detectDevice(ua) {
  const agent = ua || '';
  const isTablet = /iPad|Tablet|PlayBook|Silk/i.test(agent) || (/Android/i.test(agent) && !/Mobile/i.test(agent));
  const isMobile = /Mobi|Android.*Mobile|iPhone|iPod|BlackBerry|IEMobile|Opera Mini/i.test(agent);
  if (isTablet) return 'tablet';
  if (isMobile) return 'mobile';
  return 'desktop';
}

// Device-specific pages
app.get('/mobile', (_req, res) => {
  res.render('mobile', { title: 'RandomIPGen', device: 'mobile' });
});

app.get('/tablet', (_req, res) => {
  res.render('tablet', { title: 'RandomIPGen', device: 'tablet' });
});

// Home with automatic device detection
app.get('/', (req, res) => {
  const device = detectDevice(req.headers['user-agent']);
  if (device === 'mobile') return res.redirect('/mobile');
  if (device === 'tablet') return res.redirect('/tablet');
  res.render('index', { title: 'RandomIPGen', device: 'desktop' });
});

app.get('/about', (_req, res) => {
  res.render('about', { title: 'About - RandomIPGen', device: 'desktop' });
});

app.get('/privacy', (_req, res) => {
  res.render('privacy', { title: 'Privacy Policy - RandomIPGen', device: 'desktop' });
});

app.get('/terms', (_req, res) => {
  res.render('terms', { title: 'Terms of Service - RandomIPGen', device: 'desktop' });
});

// Rate limit API generation endpoint
app.use('/api/generate', rateLimiter);

// API method guard
app.all('/api/generate', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.status(405).set('Allow', 'POST').json({
      success: false,
      error: 'Method not allowed. Use POST.',
    });
    return;
  }
  next();
});

app.post('/api/generate', (req, res) => {
  res.set('Cache-Control', 'no-store');

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const { version, count } = body;
  const range = body.range === undefined ? 'any' : body.range;

  if (!isValidVersion(version)) {
    return res.status(400).json({
      success: false,
      error: 'Invalid "version". Accepted values: "ipv4", "ipv6".',
    });
  }

  if (!isValidRange(version, range)) {
    return res.status(400).json({
      success: false,
      error: `Invalid "range". Accepted values: ${allowedRanges(version).join(', ')}.`,
    });
  }

  if (!isValidCount(count)) {
    return res.status(400).json({
      success: false,
      error: 'Invalid "count". Must be an integer between 1 and 100.',
    });
  }

  try {
    const addresses = generateAddresses(version, count, range);
    return res.status(200).json({
      success: true,
      version,
      range,
      count: addresses.length,
      addresses,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: 'Failed to generate addresses. Please try again.',
    });
  }
});

async function resolveMcpUser(req) {
  const h = req.headers?.authorization || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  return auth.resolveUserByAccessToken(m[1].trim());
}

// MCP Streamable HTTP endpoint
app.post('/mcp', async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Cache-Control', 'no-store');
  const user = await resolveMcpUser(req).catch(() => null);
  const ctx = { user };
  const body = req.body;

  if (Array.isArray(body)) {
    const results = (await Promise.all(body.map((r) => handleMcpRequest(r, ctx)))).filter((r) => r !== null);
    return res.status(200).json(results);
  }

  const result = await handleMcpRequest(body, ctx);
  if (result === null) {
    return res.status(202).end();
  }
  return res.status(200).json(result);
});

app.options('/mcp', (_req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.status(204).end();
});

app.get('/mcp', (_req, res) => {
  res.status(405).set('Allow', 'POST, DELETE').json({ error: 'Method not allowed. Use POST.' });
});

app.delete('/mcp', (_req, res) => {
  res.status(204).end();
});

// ---- Auth REST endpoints ----
app.post('/api/auth/register', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isDbEnabled()) return res.status(503).json({ success: false, error: 'Database not configured' });
  const { username, email, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ success: false, error: 'username and password required' });
  try {
    const existing = await auth.findUserByUsername(username);
    if (existing) return res.status(409).json({ success: false, error: 'Username taken' });
    const id = await auth.createUser(username, email, password);
    const token = auth.signSession(id);
    auth.setSessionCookie(res, token);
    return res.status(201).json({ success: true, user: { id, username, email } });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isDbEnabled()) return res.status(503).json({ success: false, error: 'Database not configured' });
  const { username, password } = req.body || {};
  try {
    const u = await auth.findUserByUsername(username);
    if (!u || !auth.verifyPassword(password, u.password_hash)) {
      return res.status(401).json({ success: false, error: 'Invalid credentials' });
    }
    const token = auth.signSession(u.id);
    auth.setSessionCookie(res, token);
    return res.status(200).json({ success: true, user: { id: u.id, username: u.username, email: u.email } });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/auth/logout', (_req, res) => {
  auth.clearSessionCookie(res);
  res.status(200).json({ success: true });
});

app.get('/api/auth/me', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isDbEnabled()) return res.status(503).json({ success: false, error: 'Database not configured' });
  const cookies = auth.parseCookies(req);
  const uid = auth.verifySession(cookies.session);
  if (!uid) return res.status(401).json({ success: false, error: 'Not authenticated' });
  const u = await auth.findUserById(uid);
  if (!u) return res.status(401).json({ success: false, error: 'Not authenticated' });
  return res.status(200).json({ success: true, user: u });
});

function baseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}

// ---- OAuth / Well-known ----
app.get('/.well-known/oauth-protected-resource', (req, res) => {
  const base = baseUrl(req);
  res.set('Cache-Control', 'no-store');
  res.json({
    resource: base + '/mcp',
    authorization_servers: [base],
    scopes_supported: ['mcp'],
    bearer_methods_supported: ['header'],
  });
});

app.get('/.well-known/oauth-authorization-server', (req, res) => {
  const base = baseUrl(req);
  res.set('Cache-Control', 'no-store');
  res.json({
    issuer: base,
    authorization_endpoint: base + '/oauth/authorize',
    token_endpoint: base + '/oauth/token',
    registration_endpoint: base + '/oauth/register',
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256', 'plain'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
    scopes_supported: ['mcp'],
  });
});

app.post('/oauth/register', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isDbEnabled()) return res.status(503).json({ error: 'Database not configured' });
  const redirectUris = (req.body && req.body.redirect_uris) || [];
  try {
    const client = await auth.createOauthClient(redirectUris);
    return res.status(201).json({
      client_id: client.client_id,
      client_secret: client.client_secret,
      redirect_uris: client.redirect_uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_post',
    });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

// login page for oauth
app.get('/login', (req, res) => {
  const next = req.query.next || '/';
  res.set('Content-Type', 'text/html');
  res.send(`<!doctype html><html><body style="font-family:sans-serif;max-width:400px;margin:40px auto">
    <h2>Login</h2>
    <form method="POST" action="/login">
      <input type="hidden" name="next" value="${String(next).replace(/"/g,'&quot;')}"/>
      <p><input name="username" placeholder="username" required style="width:100%"/></p>
      <p><input name="password" type="password" placeholder="password" required style="width:100%"/></p>
      <p><button type="submit">Login</button></p>
    </form>
    <p>No account? <a href="/register?next=${encodeURIComponent(next)}">Register</a></p>
  </body></html>`);
});

app.get('/register', (req, res) => {
  const next = req.query.next || '/';
  res.set('Content-Type', 'text/html');
  res.send(`<!doctype html><html><body style="font-family:sans-serif;max-width:400px;margin:40px auto">
    <h2>Register</h2>
    <form method="POST" action="/register">
      <input type="hidden" name="next" value="${String(next).replace(/"/g,'&quot;')}"/>
      <p><input name="username" placeholder="username" required style="width:100%"/></p>
      <p><input name="email" placeholder="email" style="width:100%"/></p>
      <p><input name="password" type="password" placeholder="password" required style="width:100%"/></p>
      <p><button type="submit">Register</button></p>
    </form>
  </body></html>`);
});

app.post('/login', express.urlencoded({ extended: true }), async (req, res) => {
  const { username, password, next } = req.body || {};
  const u = await auth.findUserByUsername(username).catch(() => null);
  if (!u || !auth.verifyPassword(password, u.password_hash)) {
    return res.status(401).send('Invalid credentials');
  }
  const token = auth.signSession(u.id);
  auth.setSessionCookie(res, token);
  res.redirect(next || '/');
});

app.post('/register', express.urlencoded({ extended: true }), async (req, res) => {
  const { username, email, password, next } = req.body || {};
  try {
    await auth.createUser(username, email, password);
    const u = await auth.findUserByUsername(username);
    const token = auth.signSession(u.id);
    auth.setSessionCookie(res, token);
    res.redirect(next || '/');
  } catch (e) {
    res.status(400).send(e.message);
  }
});

app.get('/oauth/authorize', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isDbEnabled()) return res.status(503).send('Database not configured');
  const { response_type, client_id, redirect_uri, code_challenge, code_challenge_method, state, scope, resource } = req.query;
  if (response_type !== 'code') return res.status(400).send('unsupported response_type');
  const client = await auth.findOauthClient(client_id);
  if (!client) return res.status(400).send('unknown client_id');
  const cookies = auth.parseCookies(req);
  const uid = auth.verifySession(cookies.session);
  if (!uid) {
    const next = req.originalUrl;
    return res.redirect('/login?next=' + encodeURIComponent(next));
  }
  // auto-approve
  const code = auth.randomToken(32);
  const expires = new Date(Date.now() + 10 * 60 * 1000);
  await q(
    'INSERT INTO oauth_codes (code, client_id, user_id, redirect_uri, code_challenge, code_challenge_method, scope, resource, expires_at) VALUES (?,?,?,?,?,?,?,?,?)',
    [code, client_id, uid, redirect_uri, code_challenge, code_challenge_method || 'S256', scope, resource, expires]
  );
  const url = new URL(redirect_uri);
  url.searchParams.set('code', code);
  if (state) url.searchParams.set('state', state);
  res.redirect(url.toString());
});

app.post('/oauth/token', express.urlencoded({ extended: true }), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Content-Type', 'application/json');
  if (!isDbEnabled()) return res.status(503).json({ error: 'Database not configured' });
  const { grant_type, code, redirect_uri, client_id, code_verifier, refresh_token, resource } = req.body || {};
  if (grant_type === 'authorization_code') {
    const rows = await q('SELECT * FROM oauth_codes WHERE code = ? AND used = 0', [code]);
    const c = rows[0];
    if (!c) return res.status(400).json({ error: 'invalid_grant' });
    if (new Date(c.expires_at).getTime() < Date.now()) return res.status(400).json({ error: 'invalid_grant' });
    if (c.redirect_uri && redirect_uri && c.redirect_uri !== redirect_uri) return res.status(400).json({ error: 'invalid_grant' });
    if (c.client_id !== client_id) return res.status(400).json({ error: 'invalid_client' });
    if (!auth.pkceVerify(code_verifier, c.code_challenge, c.code_challenge_method)) return res.status(400).json({ error: 'invalid_grant' });
    // mark used
    await q('UPDATE oauth_codes SET used = 1 WHERE code = ?', [code]);
    const accessToken = auth.randomToken(32);
    const refreshToken = auth.randomToken(32);
    const expires = new Date(Date.now() + 60 * 60 * 1000);
    await q(
      'INSERT INTO oauth_tokens (access_token, refresh_token, client_id, user_id, scope, resource, expires_at) VALUES (?,?,?,?,?,?,?)',
      [accessToken, refreshToken, client_id, c.user_id, c.scope, resource || c.resource, expires]
    );
    return res.status(200).json({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 3600,
      refresh_token: refreshToken,
      scope: c.scope,
    });
  }
  if (grant_type === 'refresh_token') {
    const rows = await q('SELECT * FROM oauth_tokens WHERE refresh_token = ?', [refresh_token]);
    const t = rows[0];
    if (!t) return res.status(400).json({ error: 'invalid_grant' });
    const accessToken = auth.randomToken(32);
    const newRefresh = auth.randomToken(32);
    const expires = new Date(Date.now() + 60 * 60 * 1000);
    await q('DELETE FROM oauth_tokens WHERE refresh_token = ?', [refresh_token]);
    await q(
      'INSERT INTO oauth_tokens (access_token, refresh_token, client_id, user_id, scope, resource, expires_at) VALUES (?,?,?,?,?,?,?)',
      [accessToken, newRefresh, t.client_id, t.user_id, t.scope, t.resource, expires]
    );
    return res.status(200).json({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 3600,
      refresh_token: newRefresh,
      scope: t.scope,
    });
  }
  return res.status(400).json({ error: 'unsupported_grant_type' });
});

// 404
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    res.status(404).set('Cache-Control', 'no-store').json({
      success: false,
      error: 'Endpoint not found.',
    });
    return;
  }
  res.status(404).send('Not found');
});

// Error handler (malformed JSON, etc.)
app.use((err, req, res, _next) => {
  res.set('Cache-Control', 'no-store');
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      success: false,
      error: 'Malformed JSON in request body.',
    });
  }
  return res.status(500).json({
    success: false,
    error: 'Internal server error.',
  });
});

// Local startup only
if (!process.env.VERCEL) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => {
    console.log(`RandomIPGen running at http://localhost:${port}`);
  });
}

export default app;