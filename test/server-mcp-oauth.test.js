import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBridgeServer } from '../src/bridge/http-server.js';

test('Streamable HTTP MCP + OAuth 2.1 PKCE DCR + Local Bridge APIs work end-to-end', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-srv-'));
  fs.writeFileSync(path.join(tmpDir, 'sample.txt'), 'line1\nline2\n', 'utf8');

  const bridge = createBridgeServer({
    workspaceDir: tmpDir,
    pairingToken: 'test-pair-token',
    mcpAuth: true,
  });

  const { port } = await bridge.listen(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Unauthorized MCP request should return 401 with WWW-Authenticate
    const unauthRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    assert.equal(unauthRes.status, 401);
    assert.ok(unauthRes.headers.get('www-authenticate')?.includes('resource_metadata='));

    // 2. OAuth metadata + DCR
    const metaRes = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
    assert.equal(metaRes.status, 200);
    const meta = await metaRes.json();
    assert.ok(meta.registration_endpoint.endsWith('/oauth/register'));

    const regRes = await fetch(`${baseUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Gemini Test Client',
        redirect_uris: ['https://gemini.google.com/oauth/callback'],
      }),
    });
    assert.equal(regRes.status, 201);
    const client = await regRes.json();
    assert.ok(client.client_id);

    // 3. PKCE S256 Authorization Code flow
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

    const authGet = await fetch(
      `${baseUrl}/oauth/authorize?client_id=${encodeURIComponent(client.client_id)}` +
        `&redirect_uri=${encodeURIComponent('https://gemini.google.com/oauth/callback')}` +
        `&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&state=xyz`,
    );
    assert.equal(authGet.status, 200);
    const html = await authGet.text();
    const consentMatch = html.match(/name="consent_id" value="([^"]+)"/);
    assert.ok(consentMatch);

    const authPost = await fetch(`${baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ consent_id: consentMatch[1], decision: 'allow' }),
      redirect: 'manual',
    });
    assert.equal(authPost.status, 302);
    const redirectLocation = new URL(authPost.headers.get('location'));
    const code = redirectLocation.searchParams.get('code');
    assert.equal(redirectLocation.searchParams.get('state'), 'xyz');
    assert.ok(code);

    const tokenRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: client.client_id,
        redirect_uri: 'https://gemini.google.com/oauth/callback',
        code,
        code_verifier: verifier,
      }),
    });
    assert.equal(tokenRes.status, 200);
    const tokens = await tokenRes.json();
    assert.ok(tokens.access_token);
    assert.ok(tokens.refresh_token);

    // 4. Streamable HTTP MCP initialize + tools/list + tools/call
    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokens.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1.0' } },
      }),
    });
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get('mcp-session-id');
    assert.ok(sessionId);

    const callRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokens.access_token}`,
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'read_file', arguments: { path: 'sample.txt' } },
      }),
    });
    assert.equal(callRes.status, 200);
    const callJson = await callRes.json();
    assert.equal(callJson.result.isError, false);
    assert.match(callJson.result.content[0].text, /1: line1/);

    // 5. Local Chrome Extension Bridge APIs
    const badPair = await fetch(`${baseUrl}/api/tools`);
    assert.equal(badPair.status, 401);

    const extTool = await fetch(`${baseUrl}/api/tool`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AG-Pairing-Token': 'test-pair-token',
      },
      body: JSON.stringify({ tool: 'read_file', args: { path: 'sample.txt' } }),
    });
    assert.equal(extTool.status, 200);
    const extJson = await extTool.json();
    assert.equal(extJson.ok, true);
    assert.match(extJson.result.content, /2: line2/);

    // 6. Plan saving blocks proxied headers and allows local direct save
    const proxiedPlan = await fetch(`${baseUrl}/api/plans`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AG-Pairing-Token': 'test-pair-token',
        'X-Forwarded-For': '8.8.8.8',
      },
      body: JSON.stringify({ fileName: 'gemini-plan.md', content: '# Plan' }),
    });
    assert.equal(proxiedPlan.status, 403);

    const localPlan = await fetch(`${baseUrl}/api/plans`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AG-Pairing-Token': 'test-pair-token',
      },
      body: JSON.stringify({ fileName: 'gemini-plan.md', content: '# Plan\n1. Do X' }),
    });
    assert.equal(localPlan.status, 200);
    const savedText = fs.readFileSync(path.join(tmpDir, '.agents', 'plans', 'gemini-plan.md'), 'utf8');
    assert.equal(savedText, '# Plan\n1. Do X');
  } finally {
    await bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
