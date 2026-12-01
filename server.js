import express from 'express';
import rateLimit from 'express-rate-limit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { generateAddresses, isValidVersion, isValidCount, isValidRange, allowedRanges } from './generator.js';
import { handleMcpPayload } from './mcp.js';
import { isDbEnabled } from './db.js';
import * as auth from './auth.js';

dotenv.config();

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

const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler(req, res) {
    res.set('Cache-Control', 'no-store');
    const message = 'Too many authentication attempts. Please wait before trying again.';
    if (req.originalUrl.startsWith('/api/auth/')) {
      return res.status(429).json({ success: false, error: message });
    }
    return res.status(429).render(req.path === '/register' ? 'register' : 'login', {
      title: req.path === '/register' ? 'Register - RandomIPGen' : 'Login - RandomIPGen',
      device: 'desktop',
      next: safeNextPath(req.body?.next),
      confirmation: false,
      error: message,
    });
  },
});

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

// Basic security headers & template locals
app.use((req, res, next) => {
  res.locals.currentPath = req.path;
  res.locals.user = null;
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  next();
});

async function attachPageUser(req, res, next) {
  if (!isDbEnabled()) return next();
  const cookies = auth.parseCookies(req);
  if (!cookies.session && !cookies.refresh_token) return next();
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, User-Agent');
  try {
    const user = await auth.getCurrentUser(req, res);
    res.locals.user = user ? auth.toPublicUser(user) : null;
  } catch {
    res.locals.user = null;
  }
  next();
}

function detectDevice(ua) {
  const agent = ua || '';
  const isTablet = /iPad|Tablet|PlayBook|Silk/i.test(agent) || (/Android/i.test(agent) && !/Mobile/i.test(agent));
  const isMobile = /Mobi|Android.*Mobile|iPhone|iPod|BlackBerry|IEMobile|Opera Mini/i.test(agent);
  if (isTablet) return 'tablet';
  if (isMobile) return 'mobile';
  return 'desktop';
}

// Device-specific pages
app.get('/mobile', attachPageUser, (_req, res) => {
  res.render('mobile', { title: 'RandomIPGen', device: 'mobile' });
});

app.get('/tablet', attachPageUser, (_req, res) => {
  res.render('tablet', { title: 'RandomIPGen', device: 'tablet' });
});

// Home with automatic device detection
app.get('/', attachPageUser, (req, res) => {
  res.set('Vary', 'Cookie, User-Agent');
  const device = detectDevice(req.headers['user-agent']);
  if (device === 'mobile') return res.redirect('/mobile');
  if (device === 'tablet') return res.redirect('/tablet');
  res.render('index', { title: 'RandomIPGen', device: 'desktop' });
});

app.get('/about', attachPageUser, (_req, res) => {
  res.render('about', { title: 'About - RandomIPGen', device: 'desktop' });
});

app.get('/privacy', attachPageUser, (_req, res) => {
  res.render('privacy', { title: 'Privacy Policy - RandomIPGen', device: 'desktop' });
});

app.get('/terms', attachPageUser, (_req, res) => {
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

function setMcpCors(res) {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version');
  res.set('Cache-Control', 'no-store');
}

// MCP Streamable HTTP endpoint
app.post('/mcp', async (req, res) => {
  setMcpCors(res);
  const user = await resolveMcpUser(req).catch(() => null);
  const outcome = await handleMcpPayload(req.body, { user });
  if (outcome.body === null) {
    return res.status(outcome.status).end();
  }
  return res.status(outcome.status).json(outcome.body);
});

app.options('/mcp', (_req, res) => {
  setMcpCors(res);
  res.status(204).end();
});

app.get('/mcp', (_req, res) => {
  setMcpCors(res);
  res.status(405).set('Allow', 'POST, DELETE, OPTIONS').json({ error: 'Method not allowed. Use POST.' });
});

app.delete('/mcp', (_req, res) => {
  setMcpCors(res);
  res.status(204).end();
});

// ---- Supabase Auth endpoints ----
function authErrorResponse(error, flow) {
  if (error.code === 'email_not_confirmed' || /email.*not confirmed/i.test(error.message || '')) {
    return { status: 403, message: 'Confirm your email address before signing in. Check your inbox for the confirmation link.' };
  }
  if (error.status === 429) return { status: 429, message: 'Too many attempts. Please wait and try again.' };
  if (flow === 'register' && (error.code === 'email_exists' || error.code === 'user_already_exists' || error.status === 422 || /already.*registered|already.*exists/i.test(error.message || ''))) {
    return { status: 409, message: 'An account with that email already exists. Try logging in instead.' };
  }
  if (flow === 'login' && [400, 401].includes(error.status)) {
    return { status: 401, message: 'Invalid email or password.' };
  }
  if (error.code === 'weak_password' || /password.*(characters|length|weak)/i.test(error.message || '')) {
    return { status: 400, message: 'Choose a stronger password with at least 8 characters.' };
  }
  if (error.code === 'invalid_email' || error.code === 'email_address_invalid') {
    return { status: 400, message: 'Enter a valid email address.' };
  }
  console.error('Supabase Auth request failed:', error.status || 'unknown', error.code || 'unexpected');
  return { status: 500, message: 'Authentication is temporarily unavailable. Please try again.' };
}

function validSignup({ username, email, password }) {
  return typeof username === 'string' && /^[a-zA-Z0-9_.-]{2,32}$/.test(username.trim()) &&
    typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) &&
    typeof password === 'string' && password.length >= 8 && password.length <= 128;
}

app.post('/api/auth/register', authRateLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isDbEnabled()) return res.status(503).json({ success: false, error: 'Supabase Auth is not configured.' });
  const { username, email, password } = req.body || {};
  if (!validSignup({ username, email, password })) {
    return res.status(400).json({ success: false, error: 'Enter a 2–32 character username, a valid email, and a password of at least 8 characters.' });
  }
  try {
    await auth.createConfirmedUser(email.trim().toLowerCase(), password, username.trim());
    const session = await auth.signIn(email.trim().toLowerCase(), password);
    auth.setSessionCookies(res, session);
    return res.status(201).json({ success: true, user: auth.toPublicUser(session.user) });
  } catch (error) {
    const friendly = authErrorResponse(error, 'register');
    return res.status(friendly.status).json({ success: false, error: friendly.message });
  }
});

app.post('/api/auth/login', authRateLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isDbEnabled()) return res.status(503).json({ success: false, error: 'Supabase Auth is not configured.' });
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
    return res.status(400).json({ success: false, error: 'Email and password are required.' });
  }
  try {
    const session = await auth.signIn(email.trim().toLowerCase(), password);
    auth.setSessionCookies(res, session);
    return res.status(200).json({ success: true, user: auth.toPublicUser(session.user) });
  } catch (error) {
    const friendly = authErrorResponse(error, 'login');
    return res.status(friendly.status).json({ success: false, error: friendly.message });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  const cookies = auth.parseCookies(req);
  if (cookies.session) await auth.signOut(cookies.session).catch(() => {});
  auth.clearSessionCookies(res);
  res.set('Cache-Control', 'no-store').status(200).json({ success: true });
});

app.get('/api/auth/me', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isDbEnabled()) return res.status(503).json({ success: false, error: 'Supabase Auth is not configured.' });
  const user = await auth.getCurrentUser(req, res);
  if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
  return res.status(200).json({ success: true, user: auth.toPublicUser(user) });
});

app.post('/api/auth/callback-session', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { access_token: accessToken, refresh_token: refreshToken } = req.body || {};
  if (typeof accessToken !== 'string' || typeof refreshToken !== 'string') {
    return res.status(400).json({ success: false, error: 'Invalid auth callback.' });
  }
  try {
    const user = await auth.getAuthUser(accessToken);
    auth.setSessionCookies(res, { access_token: accessToken, refresh_token: refreshToken, expires_in: 3600 });
    return res.status(200).json({ success: true, user: auth.toPublicUser(user) });
  } catch {
    return res.status(401).json({ success: false, error: 'Auth callback could not be verified.' });
  }
});

app.get('/auth/callback', (_req, res) => {
  res.set('Cache-Control', 'no-store').type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Confirming email</title><body><main><h1>Confirming your email…</h1><p id="message" role="status">Please wait.</p></main><script>
    (async () => {
      const message = document.getElementById('message');
      const values = new URLSearchParams(location.hash.slice(1));
      const accessToken = values.get('access_token');
      const refreshToken = values.get('refresh_token');
      if (!accessToken || !refreshToken) {
        message.textContent = 'Email confirmation finished. You can now sign in.';
        return;
      }
      try {
        const response = await fetch('/api/auth/callback-session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ access_token: accessToken, refresh_token: refreshToken }) });
        if (!response.ok) throw new Error();
        location.replace('/');
      } catch {
        message.textContent = 'We could not complete sign-in. Please return to the login page and sign in.';
      }
    })();
  </script></body></html>`);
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
  if (!isDbEnabled()) return res.status(503).json({ error: 'Supabase is not configured' });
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

// Login and registration pages
function safeNextPath(value) {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\') ? value : '/';
}

app.get('/login', attachPageUser, (req, res) => {
  res.render('login', {
    title: 'Login - RandomIPGen',
    device: 'desktop',
    next: safeNextPath(req.query.next),
    confirmation: req.query.confirmation === '1',
    error: req.query.error || '',
  });
});

app.get('/register', attachPageUser, (req, res) => {
  res.render('register', { title: 'Register - RandomIPGen', device: 'desktop', next: safeNextPath(req.query.next) });
});

app.post('/logout', async (req, res) => {
  const cookies = auth.parseCookies(req);
  if (cookies.session) await auth.signOut(cookies.session).catch(() => {});
  auth.clearSessionCookies(res);
  res.set('Cache-Control', 'no-store');
  return res.redirect(safeNextPath(req.body?.next || req.query?.next));
});

app.post('/login', authRateLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  const next = safeNextPath(req.body?.next);
  if (!isDbEnabled()) {
    return res.status(503).render('login', {
      title: 'Login - RandomIPGen', device: 'desktop', next,
      confirmation: false, error: 'Account sign-in is not configured on this deployment.',
    });
  }
  try {
    const session = await auth.signIn(typeof email === 'string' ? email.trim().toLowerCase() : email, password);
    auth.setSessionCookies(res, session);
    return res.redirect(next);
  } catch (error) {
    const friendly = authErrorResponse(error, 'login');
    return res.status(friendly.status).render('login', {
      title: 'Login - RandomIPGen', device: 'desktop', next,
      confirmation: false, error: friendly.message,
    });
  }
});

app.post('/register', authRateLimiter, async (req, res) => {
  const { username, email, password } = req.body || {};
  const next = safeNextPath(req.body?.next);
  if (!isDbEnabled()) {
    return res.status(503).render('register', {
      title: 'Register - RandomIPGen', device: 'desktop', next,
      error: 'Account registration is not configured on this deployment.',
    });
  }
  if (!validSignup({ username, email, password })) {
    return res.status(400).render('register', {
      title: 'Register - RandomIPGen', device: 'desktop', next,
      error: 'Enter a 2–32 character username, a valid email, and a password of at least 8 characters.',
    });
  }
  try {
    await auth.createConfirmedUser(email.trim().toLowerCase(), password, username.trim());
    const session = await auth.signIn(email.trim().toLowerCase(), password);
    auth.setSessionCookies(res, session);
    return res.redirect(next);
  } catch (error) {
    const friendly = authErrorResponse(error, 'register');
    return res.status(friendly.status).render('register', {
      title: 'Register - RandomIPGen', device: 'desktop', next, error: friendly.message,
    });
  }
});

app.get('/oauth/authorize', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isDbEnabled()) return res.status(503).send('Supabase is not configured');
  const { response_type, client_id, redirect_uri, code_challenge, code_challenge_method, state, scope, resource } = req.query;
  if (response_type !== 'code' || typeof client_id !== 'string' || typeof redirect_uri !== 'string') {
    return res.status(400).send('invalid_request');
  }
  try {
    const client = await auth.findOauthClient(client_id);
    if (!client) return res.status(400).send('unknown_client');
    if (!Array.isArray(client.redirect_uris) || !client.redirect_uris.includes(redirect_uri)) {
      return res.status(400).send('invalid_redirect_uri');
    }
    const user = await auth.getCurrentUser(req, res);
    if (!user) return res.redirect('/login?next=' + encodeURIComponent(safeNextPath(req.originalUrl)));
    const code = auth.randomToken(32);
    await auth.createOauthCode({
      code,
      client_id,
      user_id: user.id,
      redirect_uri,
      code_challenge: typeof code_challenge === 'string' ? code_challenge : null,
      code_challenge_method: typeof code_challenge_method === 'string' ? code_challenge_method : 'S256',
      scope: typeof scope === 'string' ? scope : null,
      resource: typeof resource === 'string' ? resource : null,
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });
    const destination = new URL(redirect_uri);
    destination.searchParams.set('code', code);
    if (typeof state === 'string') destination.searchParams.set('state', state);
    return res.redirect(destination.toString());
  } catch (error) {
    console.error('OAuth authorization failed:', error.message);
    return res.status(500).send('authorization_error');
  }
});

app.post('/oauth/token', express.urlencoded({ extended: true }), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Content-Type', 'application/json');
  if (!isDbEnabled()) return res.status(503).json({ error: 'server_error' });
  const { grant_type, code, redirect_uri, client_id, code_verifier, refresh_token, resource } = req.body || {};
  try {
    if (grant_type === 'authorization_code') {
      const record = await auth.findOauthCode(code);
      if (!record || new Date(record.expires_at).getTime() < Date.now()) return res.status(400).json({ error: 'invalid_grant' });
      if (record.redirect_uri !== redirect_uri) return res.status(400).json({ error: 'invalid_grant' });
      if (record.client_id !== client_id) return res.status(400).json({ error: 'invalid_client' });
      if (!auth.pkceVerify(code_verifier, record.code_challenge, record.code_challenge_method)) return res.status(400).json({ error: 'invalid_grant' });
      const consumed = await auth.consumeOauthCode(code);
      if (!consumed) return res.status(400).json({ error: 'invalid_grant' });
      const accessToken = auth.randomToken(32);
      const refreshToken = auth.randomToken(32);
      await auth.createOauthToken({
        access_token: accessToken,
        refresh_token: refreshToken,
        client_id,
        user_id: record.user_id,
        scope: record.scope,
        resource: resource || record.resource,
        expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        refresh_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      });
      return res.status(200).json({ access_token: accessToken, token_type: 'Bearer', expires_in: 3600, refresh_token: refreshToken, scope: record.scope });
    }
    if (grant_type === 'refresh_token') {
      const record = await auth.findOauthTokenByRefreshToken(refresh_token);
      if (!record || new Date(record.refresh_expires_at).getTime() < Date.now()) return res.status(400).json({ error: 'invalid_grant' });
      const removed = await auth.deleteOauthTokenByRefreshToken(refresh_token);
      if (!removed) return res.status(400).json({ error: 'invalid_grant' });
      const accessToken = auth.randomToken(32);
      const newRefreshToken = auth.randomToken(32);
      await auth.createOauthToken({
        access_token: accessToken,
        refresh_token: newRefreshToken,
        client_id: record.client_id,
        user_id: record.user_id,
        scope: record.scope,
        resource: record.resource,
        expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        refresh_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      });
      return res.status(200).json({ access_token: accessToken, token_type: 'Bearer', expires_in: 3600, refresh_token: newRefreshToken, scope: record.scope });
    }
    return res.status(400).json({ error: 'unsupported_grant_type' });
  } catch (error) {
    console.error('OAuth token request failed:', error.message);
    return res.status(500).json({ error: 'server_error' });
  }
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
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`RandomIPGen running at http://0.0.0.0:${port}`);
  });
}

export default app;
