import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';

process.env.VERCEL = '1';
const { default: app } = await import('../server.js');

let server;
let base;

test.before(async () => {
  server = http.createServer(app);
  server.listen(0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server.close();
});

test('home page renders', async () => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /Random IP Generator/);
});

test('privacy and terms pages render', async () => {
  const p = await fetch(base + '/privacy');
  const t = await fetch(base + '/terms');
  assert.equal(p.status, 200);
  assert.equal(t.status, 200);
});

test('api generates ipv4 addresses', async () => {
  const res = await fetch(base + '/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: 'ipv4', count: 3 }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.count, 3);
  assert.equal(data.addresses.length, 3);
});

test('api rejects invalid version', async () => {
  const res = await fetch(base + '/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: 'ipv5', count: 3 }),
  });
  assert.equal(res.status, 400);
});

test('api rejects malformed json', async () => {
  const res = await fetch(base + '/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{bad json}',
  });
  assert.equal(res.status, 400);
});

test('mcp endpoint generates addresses', async () => {
  const res = await fetch(base + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'generate_ips', arguments: { version: 'ipv6', count: 2 } },
    }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.match(data.result.content[0].text, /success/);
});

test('home sets Vary: User-Agent and device views render', async () => {
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('vary') || '', /User-Agent/i);

  const mobile = await fetch(base + '/mobile');
  const tablet = await fetch(base + '/tablet');
  const about = await fetch(base + '/about');
  assert.equal(mobile.status, 200);
  assert.equal(tablet.status, 200);
  assert.equal(about.status, 200);
});

test('static assets serve cleanly', async () => {
  const css = await fetch(base + '/css/style.css');
  const js = await fetch(base + '/js/main.js');
  assert.equal(css.status, 200);
  assert.equal(js.status, 200);
});

test('api generates addresses within private ipv4 range', async () => {
  const res = await fetch(base + '/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: 'ipv4', count: 5, range: 'private' }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.range, 'private');
  assert.equal(data.addresses.length, 5);
});

test('mcp supports initialize, ping, notifications, and batch rules', async () => {
  const initRes = await fetch(base + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    }),
  });
  assert.equal(initRes.status, 200);
  const initData = await initRes.json();
  assert.equal(initData.result.protocolVersion, '2025-03-26');

  const notifRes = await fetch(base + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  assert.equal(notifRes.status, 202);

  const emptyBatchRes = await fetch(base + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([]),
  });
  assert.equal(emptyBatchRes.status, 400);
  const emptyBatchData = await emptyBatchRes.json();
  assert.equal(emptyBatchData.error.code, -32600);

  const batchPingRes = await fetch(base + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'ping' },
    ]),
  });
  assert.equal(batchPingRes.status, 200);
  const batchPingData = await batchPingRes.json();
  assert.equal(batchPingData.length, 1);
  assert.deepEqual(batchPingData[0].result, {});
});

test('mcp tools validate parameters and format ipv6 ports properly', async () => {
  const callMcp = async (name, args, id = 1) => {
    const res = await fetch(base + '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
    });
    return res.json();
  };

  const badRanges = await callMcp('list_ranges', { version: 'ipv5' });
  assert.equal(badRanges.result.isError, true);

  const badPrefix = await callMcp('validate_ip', { version: 'ipv4', ip: '192.168.1.1/99' });
  assert.equal(JSON.parse(badPrefix.result.content[0].text).valid, false);

  const infoAuto = await callMcp('ip_info', { ip: '10.0.0.1' });
  const infoPayload = JSON.parse(infoAuto.result.content[0].text);
  assert.equal(infoPayload.version, 'ipv4');
  assert.equal(infoPayload.info.private, true);

  const infoBad = await callMcp('ip_info', { version: 'ipv4', ip: 'not-an-ip' });
  assert.equal(infoBad.result.isError, true);

  const portsRes = await callMcp('generate_with_ports', { version: 'ipv6', count: 2, minPort: 8000, maxPort: 8080 });
  const portsPayload = JSON.parse(portsRes.result.content[0].text);
  assert.equal(portsPayload.formatted.length, 2);
  for (const item of portsPayload.formatted) {
    assert.match(item, /^\[.+\]:80\d{2}$/);
  }

  const bulkRes = await callMcp('bulk_validate', { version: 'ipv4', ips: ['1.1.1.1', 'bad', '8.8.8.8/24'] });
  const bulkPayload = JSON.parse(bulkRes.result.content[0].text);
  assert.equal(bulkPayload.total, 3);
  assert.equal(bulkPayload.validCount, 2);
  assert.equal(bulkPayload.invalidCount, 1);
});

test('logout clears cookies and redirects safely, and cookie flags follow protocol', async () => {
  const loginPage = await fetch(base + '/login');
  assert.equal(loginPage.status, 200);
  const loginHtml = await loginPage.text();
  assert.match(loginHtml, /action="\/login"/);

  const logoutRes = await fetch(base + '/logout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'next=/about',
    redirect: 'manual',
  });
  assert.equal(logoutRes.status, 302);
  assert.equal(logoutRes.headers.get('location'), '/about');
  const setCookie = logoutRes.headers.get('set-cookie') || '';
  assert.match(setCookie, /session=;/);
  assert.match(setCookie, /Max-Age=0/);

  const { setSessionCookies } = await import('../auth.js');
  const appended = [];
  const fakeRes = { append: (_name, val) => appended.push(val) };
  setSessionCookies(fakeRes, { access_token: 'a', refresh_token: 'r', expires_in: 3600 }, { secure: true, headers: {} });
  assert.match(appended[0], /SameSite=None; Secure/);

  const localAppended = [];
  const fakeLocalRes = { append: (_name, val) => localAppended.push(val) };
  setSessionCookies(fakeLocalRes, { access_token: 'a', refresh_token: 'r', expires_in: 3600 }, { secure: false, headers: {} });
  assert.match(localAppended[0], /SameSite=Lax/);
  assert.doesNotMatch(localAppended[0], /Secure/);
});