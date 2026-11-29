import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { URL } from 'node:url';
import {
  resolvePlanSavePath,
  resolveWorkspaceRoot,
  WorkspaceSecurityError,
} from '../workspace/security.js';
import { createWorkspaceToolkit } from '../workspace/tools.js';
import { createOAuthServer } from '../oauth/server.js';
import { createMcpHandler } from '../mcp/server.js';
import { loadConfig, recordWorkspaceUsage } from './config.js';

const MAX_BODY_BYTES = 1024 * 1024;

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, data, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(data, null, 2));
}

function isAllowedCorsOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  if (origin === 'https://gemini.google.com') return true;
  if (origin.startsWith('chrome-extension://')) return true;
  if (origin.startsWith('http://127.0.0.1:') || origin.startsWith('http://localhost:')) return true;
  return false;
}

function isLoopbackDirectRequest(req) {
  if (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['forwarded']) {
    return false;
  }
  const addr = req.socket?.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export function createBridgeServer({
  workspaceDir,
  pairingToken = crypto.randomBytes(24).toString('hex'),
  mcpAuth = true,
  publicUrl = null,
  initWorkspace = false,
  allowWrite = false,
} = {}) {
  let workspaceRoot = resolveWorkspaceRoot(workspaceDir || process.cwd(), { init: initWorkspace });
  let projectName = path.basename(workspaceRoot);
  let currentAllowWrite = Boolean(allowWrite);
  let toolkit = createWorkspaceToolkit(workspaceRoot, { allowWrite: currentAllowWrite });
  const mcpHandler = createMcpHandler({ toolkit });

  let currentPublicUrl = publicUrl;
  let boundPort = 0;

  function getIssuerUrl(req) {
    if (currentPublicUrl) return currentPublicUrl.replace(/\/+$/, '');
    const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    const host = req.headers.host || `127.0.0.1:${boundPort}`;
    return `${proto}://${host}`;
  }

  const oauth = createOAuthServer({ getIssuerUrl, projectName });

  function switchWorkspace({ targetDir, init = false, nextAllowWrite = currentAllowWrite }) {
    const resolved = resolveWorkspaceRoot(targetDir, { init: Boolean(init) });
    workspaceRoot = resolved;
    projectName = path.basename(resolved);
    currentAllowWrite = Boolean(nextAllowWrite);
    toolkit = createWorkspaceToolkit(workspaceRoot, { allowWrite: currentAllowWrite });
    mcpHandler.setToolkit(toolkit);
    recordWorkspaceUsage(workspaceRoot, currentAllowWrite);
    return workspaceRoot;
  }

  function timingSafeTokenMatch(provided) {
    if (!provided || typeof provided !== 'string') return false;
    const a = Buffer.from(provided);
    const b = Buffer.from(pairingToken);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (origin && isAllowedCorsOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-AG-Pairing-Token, Mcp-Session-Id');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    try {
      // OAuth 2.1 Discovery & Endpoints
      if (pathname === '/.well-known/oauth-authorization-server' && req.method === 'GET') {
        return oauth.handleMetadata(req, res);
      }
      if (pathname === '/.well-known/oauth-protected-resource' && req.method === 'GET') {
        return oauth.handleProtectedResourceMetadata(req, res);
      }
      if (pathname === '/oauth/register' && req.method === 'POST') {
        const body = await readRequestBody(req);
        return oauth.handleRegister(req, res, body);
      }
      if (pathname === '/oauth/authorize' && req.method === 'GET') {
        return oauth.handleAuthorizeGet(req, res, urlObj);
      }
      if (pathname === '/oauth/authorize' && req.method === 'POST') {
        const body = await readRequestBody(req);
        return oauth.handleAuthorizePost(req, res, body);
      }
      if (pathname === '/oauth/token' && req.method === 'POST') {
        const body = await readRequestBody(req);
        return oauth.handleToken(req, res, body);
      }

      // Streamable HTTP MCP Endpoint (Mode A: Gemini Connected Apps / DevMode)
      if (pathname === '/mcp') {
        if (mcpAuth) {
          const tokenRecord = oauth.verifyBearerToken(req.headers.authorization);
          if (!tokenRecord) {
            const issuer = getIssuerUrl(req);
            res.writeHead(401, {
              'Content-Type': 'application/json; charset=utf-8',
              'WWW-Authenticate': `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource"`,
            });
            return res.end(JSON.stringify({ error: 'unauthorized', error_description: 'Valid OAuth Bearer token required.' }));
          }
        }
        const body = req.method === 'POST' ? await readRequestBody(req) : '';
        return await mcpHandler.handleHttp(req, res, body);
      }

      // Health endpoint (non-sensitive summary)
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          service: 'antigravity-with-gemini',
          projectName,
          workspacePath: workspaceRoot,
          mode: currentAllowWrite ? 'read+scaffold-write' : 'read-only',
          allowWrite: currentAllowWrite,
          mcpAuth,
        });
      }

      // Local Chrome Extension Bridge APIs (Mode B)
      if (pathname.startsWith('/api/')) {
        const providedToken = req.headers['x-ag-pairing-token'];
        if (!timingSafeTokenMatch(providedToken)) {
          return sendJson(res, 401, { error: 'Invalid or missing X-AG-Pairing-Token header.' });
        }

        if (pathname === '/api/tools' && req.method === 'GET') {
          const info = await toolkit.executeTool('workspace_info', {});
          const cfg = loadConfig();
          return sendJson(res, 200, {
            workspace: { ...info, workspacePath: workspaceRoot },
            recentWorkspaces: cfg.recentWorkspaces || [],
            tools: toolkit.definitions,
          });
        }

        if (pathname === '/api/workspace' && req.method === 'POST') {
          if (!isLoopbackDirectRequest(req)) {
            return sendJson(res, 403, { error: 'Workspace switching is restricted to direct local loopback requests.' });
          }
          const bodyText = await readRequestBody(req);
          let payload;
          try {
            payload = JSON.parse(bodyText || '{}');
          } catch {
            return sendJson(res, 400, { error: 'Invalid JSON body.' });
          }
          if (!payload.path || typeof payload.path !== 'string') {
            return sendJson(res, 400, { error: '`path` directory string is required.' });
          }
          try {
            switchWorkspace({
              targetDir: payload.path,
              init: Boolean(payload.init),
              nextAllowWrite: payload.allowWrite !== undefined ? Boolean(payload.allowWrite) : currentAllowWrite,
            });
            const info = await toolkit.executeTool('workspace_info', {});
            const cfg = loadConfig();
            return sendJson(res, 200, {
              ok: true,
              workspace: { ...info, workspacePath: workspaceRoot },
              recentWorkspaces: cfg.recentWorkspaces || [],
              tools: toolkit.definitions,
            });
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err.message, code: err.code || 'WORKSPACE_ERROR' });
          }
        }

        if (pathname === '/api/tool' && req.method === 'POST') {
          const bodyText = await readRequestBody(req);
          let payload;
          try {
            payload = JSON.parse(bodyText || '{}');
          } catch {
            return sendJson(res, 400, { error: 'Invalid JSON body.' });
          }
          if (!payload.tool || typeof payload.tool !== 'string') {
            return sendJson(res, 400, { error: '`tool` name is required.' });
          }
          if ((payload.tool === 'create_dir' || payload.tool === 'write_file') && !isLoopbackDirectRequest(req)) {
            return sendJson(res, 403, {
              ok: false,
              error: 'Write tools are restricted to direct local loopback requests.',
              code: 'LOOPBACK_ONLY',
            });
          }
          try {
            const result = await toolkit.executeTool(payload.tool, payload.args ?? {}, {
              approved: Boolean(payload.approved),
            });
            return sendJson(res, 200, { ok: true, tool: payload.tool, result });
          } catch (err) {
            const code = err?.code || 'TOOL_ERROR';
            const status = code === 'APPROVAL_REQUIRED' ? 409 : err instanceof WorkspaceSecurityError ? 403 : 400;
            return sendJson(res, status, {
              ok: false,
              error: err.message,
              code,
              requiresApproval: code === 'APPROVAL_REQUIRED',
            });
          }
        }

        // Local-only plan handoff saver: strictly loopback, never reachable through tunnel/proxy
        if (pathname === '/api/plans' && req.method === 'POST') {
          if (!isLoopbackDirectRequest(req)) {
            return sendJson(res, 403, { error: 'Plan saving is restricted to direct local loopback requests.' });
          }
          const bodyText = await readRequestBody(req);
          let payload;
          try {
            payload = JSON.parse(bodyText || '{}');
          } catch {
            return sendJson(res, 400, { error: 'Invalid JSON body.' });
          }
          if (!payload.content || typeof payload.content !== 'string') {
            return sendJson(res, 400, { error: '`content` markdown string is required.' });
          }
          const targetPath = resolvePlanSavePath(workspaceRoot, payload.fileName || 'gemini-plan.md');
          fs.writeFileSync(targetPath, payload.content, 'utf8');
          const relSaved = path.relative(workspaceRoot, targetPath).split(path.sep).join('/');
          return sendJson(res, 200, { ok: true, savedPath: relSaved });
        }

        return sendJson(res, 404, { error: 'API endpoint not found.' });
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      return sendJson(res, 500, { error: err?.message || 'Internal server error' });
    }
  });

  return {
    get workspaceRoot() {
      return workspaceRoot;
    },
    pairingToken,
    server,
    switchWorkspace,
    setPublicUrl(url) {
      currentPublicUrl = url;
    },
    listen(port = 4789, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          const address = server.address();
          boundPort = typeof address === 'object' && address ? address.port : port;
          resolve({ host, port: boundPort });
        });
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
