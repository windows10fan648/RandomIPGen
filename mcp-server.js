#!/usr/bin/env node
import http from 'node:http';
import { handleMcpPayload } from './mcp.js';
import * as auth from './auth.js';

const PORT = Number(process.env.MCP_PORT) || 3001;
const MAX_BODY_BYTES = 64 * 1024;

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version');
}

async function resolveUser(req) {
  const h = req.headers?.authorization || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  return auth.resolveUserByAccessToken(m[1].trim()).catch(() => null);
}

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;
  if (pathname !== '/mcp') {
    res.statusCode = 404;
    res.end('Not found');
    return;
  }

  setCorsHeaders(res);
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method === 'POST') {
    let body = '';
    let bytes = 0;
    let aborted = false;
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      bytes += Buffer.byteLength(chunk, 'utf8');
      if (bytes > MAX_BODY_BYTES) {
        aborted = true;
        res.statusCode = 413;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Payload too large' } }));
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on('end', async () => {
      if (aborted) return;
      let parsed;
      try {
        parsed = JSON.parse(body || '{}');
      } catch {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
        return;
      }

      const user = await resolveUser(req);
      const outcome = await handleMcpPayload(parsed, { user });
      res.statusCode = outcome.status;
      if (outcome.body === null) {
        res.end();
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(outcome.body));
    });
    return;
  }

  if (req.method === 'GET') {
    res.statusCode = 405;
    res.setHeader('Allow', 'POST, DELETE, OPTIONS');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Method not allowed. Use POST.' }));
    return;
  }

  if (req.method === 'DELETE') {
    res.statusCode = 204;
    res.end();
    return;
  }

  res.statusCode = 405;
  res.setHeader('Allow', 'POST, GET, DELETE, OPTIONS');
  res.end('Method not allowed');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`RandomIPGen MCP (Streamable HTTP) running at http://0.0.0.0:${PORT}/mcp`);
});