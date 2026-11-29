import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/bridge/config.js';
import { createBridgeServer } from '../src/bridge/http-server.js';

test('persistent config & dynamic loopback /api/workspace switching work cleanly', async () => {
  const homeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-home-'));
  const wsA = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-wsa-'));
  const wsB = path.join(wsA, 'nested-new-ws');
  fs.writeFileSync(path.join(wsA, 'a.txt'), 'from A', 'utf8');

  const prevHome = process.env.AG_GEMINI_HOME;
  process.env.AG_GEMINI_HOME = homeTmp;

  const cfg1 = loadConfig();
  const cfg2 = loadConfig();
  assert.equal(cfg1.pairingToken, cfg2.pairingToken);

  const bridge = createBridgeServer({
    workspaceDir: wsA,
    pairingToken: cfg1.pairingToken,
    mcpAuth: false,
    allowWrite: false,
  });

  const { port } = await bridge.listen(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Proxy-forwarded switch attempt is rejected
    const proxied = await fetch(`${baseUrl}/api/workspace`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AG-Pairing-Token': cfg1.pairingToken,
        'X-Forwarded-For': '1.2.3.4',
      },
      body: JSON.stringify({ path: wsB, init: true }),
    });
    assert.equal(proxied.status, 403);

    // 2. Direct loopback switch with init + allowWrite succeeds
    const switched = await fetch(`${baseUrl}/api/workspace`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AG-Pairing-Token': cfg1.pairingToken,
      },
      body: JSON.stringify({ path: wsB, init: true, allowWrite: true }),
    });
    assert.equal(switched.status, 200);
    const swJson = await switched.json();
    assert.equal(swJson.ok, true);
    assert.equal(swJson.workspace.allowWrite, true);
    assert.equal(fs.existsSync(wsB), true);

    // 3. New workspace can create files without approval
    const writeRes = await fetch(`${baseUrl}/api/tool`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AG-Pairing-Token': cfg1.pairingToken,
      },
      body: JSON.stringify({
        tool: 'write_file',
        args: { path: 'hello.txt', content: 'from B' },
      }),
    });
    assert.equal(writeRes.status, 200);
    assert.equal(fs.readFileSync(path.join(wsB, 'hello.txt'), 'utf8'), 'from B');
  } finally {
    await bridge.close();
    if (prevHome === undefined) delete process.env.AG_GEMINI_HOME;
    else process.env.AG_GEMINI_HOME = prevHome;
    fs.rmSync(homeTmp, { recursive: true, force: true });
    fs.rmSync(wsA, { recursive: true, force: true });
  }
});
