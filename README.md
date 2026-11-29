# RandomIPGen

A modern, professional developer tool for generating random IPv4 and IPv6 addresses. Built with Node.js, Express, and EJS.

## Technology stack

- Node.js
- Express 5
- EJS
- Vanilla HTML, CSS, JavaScript
- random-ip-gen
- dotenv
- nodemon (development)

## Installation

```bash
pnpm install
```

## Development

```bash
pnpm dev
```

## Production startup

```bash
pnpm start
```

The server listens on `process.env.PORT || 3000`.

## API documentation

### POST /api/generate

Request body:

```json
{
  "version": "ipv4",
  "count": 10
}
```

- `version`: `"ipv4"` or `"ipv6"`.
- `count`: integer between 1 and 100.

Successful response:

```json
{
  "success": true,
  "version": "ipv4",
  "count": 10,
  "addresses": ["192.168.10.45", "172.20.14.8"]
}
```

Error responses use appropriate HTTP status codes (400, 405, 404, 500) with a JSON body `{ "success": false, "error": "..." }`. Responses include `Cache-Control: no-store`.

### Example API requests

```bash
curl -X POST https://randomipgen.duckdns.org/api/generate \
  -H "Content-Type: application/json" \
  -d '{"version":"ipv4","count":5}'
```

```bash
curl -X POST https://randomipgen.duckdns.org/api/generate \
  -H "Content-Type: application/json" \
  -d '{"version":"ipv6","count":3}'
```

## Supabase Auth and account storage

Registration and sign-in use Supabase Auth with email and password. Account preferences, IP history, and server-managed OAuth records are stored in Supabase; row-level security protects user-owned tables, while OAuth credentials stay server-side.

The runtime requires `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and the server-only `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEY`). In v0, these are supplied by the connected Supabase integration. `NEXT_PUBLIC_DEV_SUPABASE_REDIRECT_URL` is optional and is used for the email-confirmation callback in v0 previews. Never expose the service-role key to browser code.

Email confirmation may be required by the Supabase project. New users should follow the confirmation link before signing in. This changes the app's runtime storage; it does not copy existing TiDB rows. Existing TiDB password hashes are not imported because Supabase Auth cannot verify the app's previous custom hashes, so existing users need to register again and historical preferences/IP history must be exported separately if they need to be retained.

## Vercel deployment

1. Push the repository to GitHub.
2. Import the repository into Vercel and connect the Supabase integration.
3. Ensure the Supabase Auth redirect allowlist includes the app's `/auth/callback` URL and the v0 preview redirect URL when testing previews.
4. Deploy the website and access the application and API at its provided URL.

## MCP server

Run a Streamable HTTP MCP server:

```bash
node mcp-server.js
```

It listens on `http://localhost:3001/mcp` by default and exposes `generate_ips` and `validate_ip` tools. The same endpoint is also mounted in the Express app at `/mcp`.

## Recent changes

- Added device-specific views (/mobile, /tablet) with touch-optimized UI.
- Added IPv4/IPv6 IP range selector with backend filtering.
- Added Export as JSON and append-random-ports toggle (IPv6 uses bracket formatting).
- Added rate limiting (100 requests/minute per IP) and `trust proxy`.
- Added "Copied!" feedback and About link theming.
- Added MCP server (Streamable HTTP) for LLM tool access.
- Added MCP tools: list_ranges, ip_info, generate_with_ports, generate_in_cidr, bulk_validate.
- Migrated account sign-in, preferences, IP history, and OAuth persistence from TiDB to Supabase.
- Added dark/light theme toggle with Lucide icons and persisted preference.
- Added security headers, SEO metadata, robots.txt, sitemap.xml.
- Added integration tests and localStorage persistence.

## Tests

```bash
node --test
```

## Notes

Generated addresses are random examples suitable for testing and demonstration. They do not belong to real devices and are not guaranteed to be publicly routable or online.

A legal disclaimer is displayed in the site footer.
