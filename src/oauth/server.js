import crypto from 'node:crypto';
import { URL } from 'node:url';

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sha256Base64Url(input) {
  return crypto.createHash('sha256').update(input).digest('base64url');
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(html);
}

function isAllowedRedirectUri(uriStr) {
  try {
    const parsed = new URL(uriStr);
    if (parsed.protocol === 'https:') return true;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function createOAuthServer({ getIssuerUrl, projectName }) {
  const clients = new Map();
  const authCodes = new Map();
  const accessTokens = new Map();
  const refreshTokens = new Map();
  const pendingConsents = new Map();

  const CODE_TTL_MS = 5 * 60 * 1000;
  const ACCESS_TTL_MS = 60 * 60 * 1000;
  const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

  function verifyBearerToken(authHeader) {
    if (!authHeader || typeof authHeader !== 'string') return null;
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    const record = accessTokens.get(match[1].trim());
    if (!record) return null;
    if (Date.now() > record.expiresAt) {
      accessTokens.delete(match[1].trim());
      return null;
    }
    return record;
  }

  function handleMetadata(req, res) {
    const issuer = getIssuerUrl(req);
    sendJson(res, 200, {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['mcp:read'],
    });
  }

  function handleProtectedResourceMetadata(req, res) {
    const issuer = getIssuerUrl(req);
    sendJson(res, 200, {
      resource: `${issuer}/mcp`,
      authorization_servers: [issuer],
      scopes_supported: ['mcp:read'],
      bearer_methods_supported: ['header'],
    });
  }

  function handleRegister(req, res, bodyText) {
    let payload;
    try {
      payload = JSON.parse(bodyText || '{}');
    } catch {
      return sendJson(res, 400, { error: 'invalid_client_metadata', error_description: 'Invalid JSON body.' });
    }

    const redirectUris = Array.isArray(payload.redirect_uris) ? payload.redirect_uris : [];
    if (redirectUris.length === 0 || !redirectUris.every(isAllowedRedirectUri)) {
      return sendJson(res, 400, {
        error: 'invalid_redirect_uri',
        error_description: 'redirect_uris must be non-empty HTTPS or localhost URLs.',
      });
    }

    const clientId = `ag_client_${randomToken(12)}`;
    const authMethod = payload.token_endpoint_auth_method === 'client_secret_post'
      ? 'client_secret_post'
      : 'none';
    const clientSecret = authMethod === 'client_secret_post' ? randomToken(24) : undefined;

    const record = {
      client_id: clientId,
      client_secret: clientSecret,
      client_name: typeof payload.client_name === 'string' ? payload.client_name : 'Gemini MCP Client',
      redirect_uris: redirectUris,
      token_endpoint_auth_method: authMethod,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      created_at: Math.floor(Date.now() / 1000),
    };
    clients.set(clientId, record);

    const response = { ...record };
    if (!clientSecret) delete response.client_secret;
    return sendJson(res, 201, response);
  }

  function handleAuthorizeGet(req, res, urlObj) {
    const clientId = urlObj.searchParams.get('client_id') || '';
    const redirectUri = urlObj.searchParams.get('redirect_uri') || '';
    const responseType = urlObj.searchParams.get('response_type') || '';
    const state = urlObj.searchParams.get('state') || '';
    const codeChallenge = urlObj.searchParams.get('code_challenge') || '';
    const codeChallengeMethod = urlObj.searchParams.get('code_challenge_method') || '';
    const scope = urlObj.searchParams.get('scope') || 'mcp:read';

    const client = clients.get(clientId);
    if (!client) {
      return sendHtml(res, 400, '<h3>Unknown client_id</h3><p>Register via /oauth/register first.</p>');
    }
    if (!client.redirect_uris.includes(redirectUri)) {
      return sendHtml(res, 400, '<h3>Invalid redirect_uri</h3>');
    }
    if (responseType !== 'code' || codeChallengeMethod !== 'S256' || !codeChallenge) {
      return sendHtml(res, 400, '<h3>OAuth 2.1 requires response_type=code and PKCE S256</h3>');
    }

    const consentId = randomToken(16);
    pendingConsents.set(consentId, {
      clientId,
      redirectUri,
      state,
      codeChallenge,
      scope,
      expiresAt: Date.now() + CODE_TTL_MS,
    });

    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Authorize Read-Only MCP Access</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #e2e8f0; display: grid; place-items: center; min-height: 100vh; margin: 0; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 24px; max-width: 440px; width: 92%; box-shadow: 0 10px 30px rgba(0,0,0,0.4); }
    h2 { margin-top: 0; font-size: 18px; }
    .pill { display: inline-block; background: #065f46; color: #a7f3d0; padding: 2px 8px; border-radius: 999px; font-size: 12px; margin-bottom: 12px; }
    .meta { background: #0f172a; padding: 12px; border-radius: 8px; font-size: 13px; margin: 12px 0; }
    .actions { display: flex; gap: 10px; margin-top: 18px; }
    button { flex: 1; padding: 10px 14px; border: 0; border-radius: 8px; font-weight: 600; cursor: pointer; }
    .allow { background: #3b82f6; color: white; }
    .deny { background: #334155; color: #e2e8f0; }
  </style>
</head>
<body>
  <div class="card">
    <span class="pill">Read-Only Workspace MCP</span>
    <h2>Authorize ${escapeHtml(client.client_name)}</h2>
    <p>Grant read-only access to local workspace <strong>${escapeHtml(projectName)}</strong>?</p>
    <div class="meta">
      <div><strong>Scope:</strong> ${escapeHtml(scope)}</div>
      <div><strong>Permissions:</strong> list_tree, read_file, search_code, git_status, git_diff, git_log</div>
      <div><strong>Blocked:</strong> No write/shell execution, .env and key files excluded.</div>
    </div>
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="consent_id" value="${escapeHtml(consentId)}" />
      <div class="actions">
        <button class="deny" type="submit" name="decision" value="deny">Deny</button>
        <button class="allow" type="submit" name="decision" value="allow">Approve Read-Only</button>
      </div>
    </form>
  </div>
</body>
</html>`;
    return sendHtml(res, 200, html);
  }

  function handleAuthorizePost(req, res, bodyText) {
    const params = new URLSearchParams(bodyText);
    const consentId = params.get('consent_id') || '';
    const decision = params.get('decision') || 'deny';
    const consent = pendingConsents.get(consentId);
    pendingConsents.delete(consentId);

    if (!consent || Date.now() > consent.expiresAt) {
      return sendHtml(res, 400, '<h3>Authorization session expired. Please retry.</h3>');
    }

    const redirect = new URL(consent.redirectUri);
    if (decision !== 'allow') {
      redirect.searchParams.set('error', 'access_denied');
      if (consent.state) redirect.searchParams.set('state', consent.state);
      res.writeHead(302, { Location: redirect.toString() });
      return res.end();
    }

    const code = randomToken(24);
    authCodes.set(code, {
      clientId: consent.clientId,
      redirectUri: consent.redirectUri,
      codeChallenge: consent.codeChallenge,
      scope: consent.scope,
      expiresAt: Date.now() + CODE_TTL_MS,
    });

    redirect.searchParams.set('code', code);
    if (consent.state) redirect.searchParams.set('state', consent.state);
    res.writeHead(302, { Location: redirect.toString() });
    return res.end();
  }

  function handleToken(req, res, bodyText) {
    const contentType = req.headers['content-type'] || '';
    let params;
    if (contentType.includes('application/json')) {
      try {
        const obj = JSON.parse(bodyText || '{}');
        params = new URLSearchParams(obj);
      } catch {
        return sendJson(res, 400, { error: 'invalid_request' });
      }
    } else {
      params = new URLSearchParams(bodyText);
    }

    const grantType = params.get('grant_type');
    const clientId = params.get('client_id') || '';
    const clientSecret = params.get('client_secret') || '';

    const client = clients.get(clientId);
    if (!client) {
      return sendJson(res, 401, { error: 'invalid_client' });
    }
    if (client.token_endpoint_auth_method === 'client_secret_post' && client.client_secret !== clientSecret) {
      return sendJson(res, 401, { error: 'invalid_client' });
    }

    if (grantType === 'authorization_code') {
      const code = params.get('code') || '';
      const redirectUri = params.get('redirect_uri') || '';
      const codeVerifier = params.get('code_verifier') || '';
      const record = authCodes.get(code);
      authCodes.delete(code);

      if (!record || Date.now() > record.expiresAt) {
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid or expired code.' });
      }
      if (record.clientId !== clientId || record.redirectUri !== redirectUri) {
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Client or redirect_uri mismatch.' });
      }
      if (!codeVerifier || sha256Base64Url(codeVerifier) !== record.codeChallenge) {
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed.' });
      }

      const accessToken = randomToken(32);
      const refreshToken = randomToken(32);
      accessTokens.set(accessToken, {
        clientId,
        scope: record.scope,
        expiresAt: Date.now() + ACCESS_TTL_MS,
      });
      refreshTokens.set(refreshToken, {
        clientId,
        scope: record.scope,
        expiresAt: Date.now() + REFRESH_TTL_MS,
      });

      return sendJson(res, 200, {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: Math.floor(ACCESS_TTL_MS / 1000),
        refresh_token: refreshToken,
        scope: record.scope,
      });
    }

    if (grantType === 'refresh_token') {
      const oldRefresh = params.get('refresh_token') || '';
      const record = refreshTokens.get(oldRefresh);
      refreshTokens.delete(oldRefresh);

      if (!record || Date.now() > record.expiresAt || record.clientId !== clientId) {
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid refresh_token.' });
      }

      const accessToken = randomToken(32);
      const nextRefresh = randomToken(32);
      accessTokens.set(accessToken, {
        clientId,
        scope: record.scope,
        expiresAt: Date.now() + ACCESS_TTL_MS,
      });
      refreshTokens.set(nextRefresh, {
        clientId,
        scope: record.scope,
        expiresAt: Date.now() + REFRESH_TTL_MS,
      });

      return sendJson(res, 200, {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: Math.floor(ACCESS_TTL_MS / 1000),
        refresh_token: nextRefresh,
        scope: record.scope,
      });
    }

    return sendJson(res, 400, { error: 'unsupported_grant_type' });
  }

  return {
    verifyBearerToken,
    handleMetadata,
    handleProtectedResourceMetadata,
    handleRegister,
    handleAuthorizeGet,
    handleAuthorizePost,
    handleToken,
  };
}
