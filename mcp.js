import { isIP } from 'node:net';
import {
  generateAddresses,
  isValidVersion,
  isValidCount,
  isValidRange,
  allowedRanges,
  validateIP,
  classifyIP,
  generateInCidr,
} from './generator.js';
import {
  isDbEnabled,
  deleteUserHistory,
  getUserPreferences,
  listUserHistory,
  saveUserHistory,
  saveUserPreferences,
} from './db.js';

const SUPPORTED_PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18'];
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';
const MAX_BULK_VALIDATE = 1000;

const TOOLS = [
  {
    name: 'generate_ips',
    title: 'Generate IP Addresses',
    description: 'Generate random IPv4 or IPv6 addresses for testing and demonstration.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        version: { type: 'string', enum: ['ipv4', 'ipv6'], default: 'ipv4' },
        count: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
        range: { type: 'string' },
      },
    },
  },
  {
    name: 'validate_ip',
    title: 'Validate IP Address',
    description: 'Validate an IPv4 or IPv6 address (with optional valid CIDR prefix).',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        version: { type: 'string', enum: ['ipv4', 'ipv6'] },
        ip: { type: 'string' },
      },
      required: ['version', 'ip'],
    },
  },
  {
    name: 'list_ranges',
    title: 'List IP Ranges',
    description: 'List supported IP ranges for IPv4 and/or IPv6.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        version: { type: 'string', enum: ['ipv4', 'ipv6'] },
      },
    },
  },
  {
    name: 'ip_info',
    title: 'IP Classification',
    description: 'Classify an IP address (private, loopback, multicast, etc.).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        version: { type: 'string', enum: ['ipv4', 'ipv6'] },
        ip: { type: 'string' },
      },
      required: ['ip'],
    },
  },
  {
    name: 'generate_with_ports',
    title: 'Generate IPs With Ports',
    description: 'Generate random IP addresses and append random ports.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        version: { type: 'string', enum: ['ipv4', 'ipv6'], default: 'ipv4' },
        count: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
        range: { type: 'string' },
        minPort: { type: 'integer', minimum: 1, maximum: 65535, default: 1 },
        maxPort: { type: 'integer', minimum: 1, maximum: 65535, default: 65535 },
      },
    },
  },
  {
    name: 'generate_in_cidr',
    title: 'Generate IPs In CIDR',
    description: 'Generate random IP addresses within a CIDR block.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        version: { type: 'string', enum: ['ipv4', 'ipv6'] },
        cidr: { type: 'string' },
        count: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
      },
      required: ['version', 'cidr'],
    },
  },
  {
    name: 'bulk_validate',
    title: 'Bulk Validate IPs',
    description: 'Validate multiple IP addresses at once (up to 1000).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        version: { type: 'string', enum: ['ipv4', 'ipv6'] },
        ips: { type: 'array', items: { type: 'string' }, maxItems: MAX_BULK_VALIDATE },
      },
      required: ['version', 'ips'],
    },
  },
  {
    name: 'save_history',
    title: 'Save IP History',
    description: 'Save generated IP addresses to the authenticated user account.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        version: { type: 'string', enum: ['ipv4', 'ipv6'] },
        range: { type: 'string' },
        addresses: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 },
      },
      required: ['addresses'],
    },
  },
  {
    name: 'list_history',
    title: 'List IP History',
    description: 'List saved IP history for the authenticated user.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'delete_history',
    title: 'Delete IP History',
    description: 'Delete saved IP history entries by id.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'integer', minimum: 1 } } },
      required: ['ids'],
    },
  },
  {
    name: 'get_profile',
    title: 'Get Profile',
    description: 'Get the authenticated user profile and preferences.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'update_preferences',
    title: 'Update Preferences',
    description: 'Update user preferences (theme, default version, default range).',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        theme: { type: 'string', enum: ['light', 'dark'] },
        default_version: { type: 'string', enum: ['ipv4', 'ipv6'] },
        default_range: { type: 'string' },
      },
    },
  },
];

function toolSuccess(id, payload) {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }],
    },
  };
}

function toolError(id, message) {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text: message }],
      isError: true,
    },
  };
}

function rpcError(id, code, message) {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code, message },
  };
}

export async function handleMcpRequest(req, ctx = null) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) {
    return rpcError(null, -32600, 'Invalid Request');
  }

  const { jsonrpc, id, method, params } = req;
  if (jsonrpc !== undefined && jsonrpc !== '2.0') {
    return rpcError(id ?? null, -32600, 'Invalid Request: jsonrpc must be "2.0"');
  }
  if (typeof method !== 'string' || !method) {
    return rpcError(id ?? null, -32600, 'Invalid Request: missing method');
  }

  const isNotification = !Object.prototype.hasOwnProperty.call(req, 'id') || id === undefined;

  if (method.startsWith('notifications/')) {
    return null;
  }

  if (isNotification) {
    return null;
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'initialize') {
    const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
      ? requested
      : DEFAULT_PROTOCOL_VERSION;
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'RandomIPGen', version: '1.0.0' },
      },
    };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  }

  if (method === 'tools/call') {
    if (!params || typeof params !== 'object' || typeof params.name !== 'string') {
      return rpcError(id, -32602, 'Invalid params: tool name is required');
    }

    const name = params.name;
    const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
      ? params.arguments
      : {};

    if (name === 'generate_ips') {
      const version = args.version === undefined ? 'ipv4' : args.version;
      const count = args.count === undefined ? 10 : args.count;
      const range = args.range === undefined ? 'any' : args.range;

      if (!isValidVersion(version)) {
        return toolError(id, 'Invalid version. Use "ipv4" or "ipv6".');
      }
      if (!isValidCount(count)) {
        return toolError(id, 'Invalid count. Must be an integer between 1 and 100.');
      }
      if (!isValidRange(version, range)) {
        return toolError(id, `Invalid range. Allowed: ${allowedRanges(version).join(', ')}`);
      }

      try {
        const addresses = generateAddresses(version, count, range);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ success: true, version, range, count: addresses.length, addresses }, null, 2) }],
          },
        };
      } catch (err) {
        return toolError(id, err.message);
      }
    }

    if (name === 'validate_ip') {
      if (!isValidVersion(args.version)) {
        return toolError(id, 'Invalid version. Use "ipv4" or "ipv6".');
      }
      if (typeof args.ip !== 'string' || !args.ip.trim()) {
        return toolError(id, 'Invalid ip. Expected a non-empty IP address string.');
      }
      try {
        const ok = validateIP(args.version, args.ip);
        return toolSuccess(id, { valid: ok, version: args.version, ip: args.ip.trim() });
      } catch (err) {
        return toolError(id, err.message);
      }
    }

    if (name === 'list_ranges') {
      const version = args.version;
      if (version !== undefined && !isValidVersion(version)) {
        return toolError(id, 'Invalid version. Use "ipv4" or "ipv6".');
      }
      const result = version ? { [version]: allowedRanges(version) } : { ipv4: allowedRanges('ipv4'), ipv6: allowedRanges('ipv6') };
      return toolSuccess(id, result);
    }

    if (name === 'ip_info') {
      if (typeof args.ip !== 'string' || !args.ip.trim()) {
        return toolError(id, 'Invalid ip. Expected a non-empty IP address string.');
      }
      let version = args.version;
      if (version !== undefined && !isValidVersion(version)) {
        return toolError(id, 'Invalid version. Use "ipv4" or "ipv6".');
      }
      if (version === undefined) {
        const family = isIP(args.ip.trim().split('/')[0]);
        if (family === 4) version = 'ipv4';
        else if (family === 6) version = 'ipv6';
        else return toolError(id, 'Invalid IP address.');
      }
      const info = classifyIP(version, args.ip);
      if (!info) {
        return toolError(id, `Invalid ${version.toUpperCase()} address.`);
      }
      return toolSuccess(id, { ip: args.ip.trim(), version, info });
    }

    if (name === 'generate_with_ports') {
      const version = args.version === undefined ? 'ipv4' : args.version;
      const count = args.count === undefined ? 10 : args.count;
      const range = args.range === undefined ? 'any' : args.range;
      const minPort = args.minPort === undefined ? 1 : args.minPort;
      const maxPort = args.maxPort === undefined ? 65535 : args.maxPort;

      if (!isValidVersion(version)) {
        return toolError(id, 'Invalid version. Use "ipv4" or "ipv6".');
      }
      if (!isValidCount(count)) {
        return toolError(id, 'Invalid count. Must be an integer between 1 and 100.');
      }
      if (!isValidRange(version, range)) {
        return toolError(id, `Invalid range. Allowed: ${allowedRanges(version).join(', ')}`);
      }
      if (!Number.isInteger(minPort) || !Number.isInteger(maxPort) || minPort < 1 || maxPort > 65535 || minPort > maxPort) {
        return toolError(id, 'Invalid port range. minPort and maxPort must be integers in 1..65535 with minPort <= maxPort.');
      }

      try {
        const addresses = generateAddresses(version, count, range);
        const span = maxPort - minPort + 1;
        const ports = addresses.map(() => minPort + Math.floor(Math.random() * span));
        const formatted = addresses.map((ip, i) =>
          version === 'ipv6' ? `[${ip}]:${ports[i]}` : `${ip}:${ports[i]}`
        );
        return toolSuccess(id, { success: true, version, range, count: addresses.length, addresses, ports, formatted });
      } catch (err) {
        return toolError(id, err.message);
      }
    }

    if (name === 'generate_in_cidr') {
      const version = args.version;
      const cidr = args.cidr;
      const count = args.count === undefined ? 10 : args.count;
      if (!isValidVersion(version)) {
        return toolError(id, 'Invalid version. Use "ipv4" or "ipv6".');
      }
      if (typeof cidr !== 'string' || !cidr.trim()) {
        return toolError(id, 'Invalid cidr. Expected a CIDR block like "192.168.1.0/24".');
      }
      if (!isValidCount(count)) {
        return toolError(id, 'Invalid count. Must be an integer between 1 and 100.');
      }
      try {
        const addresses = generateInCidr(version, cidr, count);
        return toolSuccess(id, { success: true, version, cidr: cidr.trim(), count: addresses.length, addresses });
      } catch (err) {
        return toolError(id, err.message);
      }
    }

    if (name === 'bulk_validate') {
      const version = args.version;
      if (!isValidVersion(version)) {
        return toolError(id, 'Invalid version. Use "ipv4" or "ipv6".');
      }
      if (!Array.isArray(args.ips)) {
        return toolError(id, 'Invalid ips. Expected an array of IP address strings.');
      }
      if (args.ips.length > MAX_BULK_VALIDATE) {
        return toolError(id, `Too many IPs. Maximum ${MAX_BULK_VALIDATE} addresses per call.`);
      }
      const results = args.ips.map((ip) => ({ ip, valid: validateIP(version, ip) }));
      const validCount = results.filter((r) => r.valid).length;
      return toolSuccess(id, {
        version,
        total: results.length,
        validCount,
        invalidCount: results.length - validCount,
        results,
      });
    }

    // Account-only tools
    const accountTools = ['save_history', 'list_history', 'delete_history', 'get_profile', 'update_preferences'];
    if (accountTools.includes(name)) {
      if (!ctx || !ctx.user) {
        return toolError(id, 'Authentication required. Provide a valid Bearer access token.');
      }
      if (!isDbEnabled()) {
        return toolError(id, 'Account storage is not configured on this server.');
      }
      const uid = ctx.user.id;
      if (name === 'save_history') {
        const version = args.version === undefined ? 'ipv4' : args.version;
        const rangeName = args.range === undefined ? 'any' : args.range;
        const addresses = args.addresses;
        if (!isValidVersion(version)) {
          return toolError(id, 'Invalid version. Use "ipv4" or "ipv6".');
        }
        if (!isValidRange(version, rangeName)) {
          return toolError(id, `Invalid range. Allowed: ${allowedRanges(version).join(', ')}`);
        }
        if (!Array.isArray(addresses) || addresses.length === 0 || addresses.length > 100 || !addresses.every((a) => typeof a === 'string' && a.length > 0)) {
          return toolError(id, 'Invalid addresses. Expected a non-empty array of 1-100 IP strings.');
        }
        try {
          await saveUserHistory(uid, version, rangeName, addresses);
          return toolSuccess(id, { success: true, saved: addresses.length });
        } catch (e) {
          return toolError(id, e.message);
        }
      }
      if (name === 'list_history') {
        try {
          const rows = await listUserHistory(uid);
          return toolSuccess(id, { history: rows });
        } catch (e) {
          return toolError(id, e.message);
        }
      }
      if (name === 'delete_history') {
        if (!Array.isArray(args.ids)) {
          return toolError(id, 'Invalid ids. Expected an array of positive integer IDs.');
        }
        const ids = args.ids.filter((n) => Number.isInteger(n) && n > 0);
        if (ids.length !== args.ids.length) {
          return toolError(id, 'Invalid ids. Every id must be a positive integer.');
        }
        if (ids.length === 0) {
          return toolSuccess(id, { deleted: 0 });
        }
        try {
          const deleted = await deleteUserHistory(uid, ids);
          return toolSuccess(id, { deleted: deleted.length });
        } catch (e) {
          return toolError(id, e.message);
        }
      }
      if (name === 'get_profile') {
        try {
          const { accessToken, ...user } = ctx.user;
          const preferences = await getUserPreferences(uid);
          return toolSuccess(id, { user, preferences });
        } catch (e) {
          return toolError(id, e.message);
        }
      }
      if (name === 'update_preferences') {
        const update = {};
        if (args.theme !== undefined) {
          if (args.theme !== 'light' && args.theme !== 'dark') {
            return toolError(id, 'Invalid theme. Use "light" or "dark".');
          }
          update.theme = args.theme;
        }
        if (args.default_version !== undefined) {
          if (!isValidVersion(args.default_version)) {
            return toolError(id, 'Invalid default_version. Use "ipv4" or "ipv6".');
          }
          update.default_version = args.default_version;
        }
        if (args.default_range !== undefined) {
          const checkVersion = update.default_version || 'ipv4';
          const validAny = update.default_version
            ? isValidRange(checkVersion, args.default_range)
            : isValidRange('ipv4', args.default_range) || isValidRange('ipv6', args.default_range);
          if (!validAny) {
            return toolError(id, 'Invalid default_range for the selected version.');
          }
          update.default_range = args.default_range;
        }
        if (Object.keys(update).length === 0) {
          return toolError(id, 'No preference fields provided to update.');
        }
        try {
          await saveUserPreferences(uid, update);
          return toolSuccess(id, { success: true });
        } catch (e) {
          return toolError(id, e.message);
        }
      }
    }

    return toolError(id, `Unknown tool: ${name}`);
  }

  return rpcError(id, -32601, `Method not found: ${method}`);
}

export async function handleMcpPayload(body, ctx = null) {
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return { status: 400, body: rpcError(null, -32600, 'Invalid Request: empty batch') };
    }
    const results = (await Promise.all(body.map((r) => handleMcpRequest(r, ctx)))).filter((r) => r !== null);
    if (results.length === 0) {
      return { status: 202, body: null };
    }
    return { status: 200, body: results };
  }

  const result = await handleMcpRequest(body, ctx);
  if (result === null) {
    return { status: 202, body: null };
  }
  return { status: 200, body: result };
}
