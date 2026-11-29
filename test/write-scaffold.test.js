import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBridgeServer } from '../src/bridge/http-server.js';

test('initWorkspace creates new project dir; create_dir and new write_file auto-run while overwrite requires approval', async () => {
  const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-init-'));
  const targetDir = path.join(baseTmp, 'brand-new-project');

  const bridge = createBridgeServer({
    workspaceDir: targetDir,
    pairingToken: 'scaffold-token',
    mcpAuth: false,
    initWorkspace: true,
    allowWrite: true,
  });

  const { port } = await bridge.listen(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    assert.equal(fs.existsSync(targetDir), true);

    // 1. create_dir succeeds without approval
    const mkdirRes = await fetch(`${baseUrl}/api/tool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AG-Pairing-Token': 'scaffold-token' },
      body: JSON.stringify({ tool: 'create_dir', args: { path: 'src/core' } }),
    });
    assert.equal(mkdirRes.status, 200);
    assert.equal(fs.existsSync(path.join(targetDir, 'src', 'core')), true);

    // 2. write_file on brand-new file succeeds without approval
    const createRes = await fetch(`${baseUrl}/api/tool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AG-Pairing-Token': 'scaffold-token' },
      body: JSON.stringify({
        tool: 'write_file',
        args: { path: 'src/core/index.js', content: 'export const v = 1;\n' },
      }),
    });
    assert.equal(createRes.status, 200);
    const createJson = await createRes.json();
    assert.equal(createJson.result.action, 'created');

    // 3. write_file on existing file without approval returns 409 APPROVAL_REQUIRED
    const overwriteBlocked = await fetch(`${baseUrl}/api/tool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AG-Pairing-Token': 'scaffold-token' },
      body: JSON.stringify({
        tool: 'write_file',
        args: { path: 'src/core/index.js', content: 'export const v = 2;\n' },
      }),
    });
    assert.equal(overwriteBlocked.status, 409);
    const blockedJson = await overwriteBlocked.json();
    assert.equal(blockedJson.requiresApproval, true);
    assert.equal(fs.readFileSync(path.join(targetDir, 'src', 'core', 'index.js'), 'utf8'), 'export const v = 1;\n');

    // 4. write_file on existing file WITH approved: true succeeds
    const overwriteApproved = await fetch(`${baseUrl}/api/tool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AG-Pairing-Token': 'scaffold-token' },
      body: JSON.stringify({
        tool: 'write_file',
        approved: true,
        args: { path: 'src/core/index.js', content: 'export const v = 2;\n' },
      }),
    });
    assert.equal(overwriteApproved.status, 200);
    assert.equal(fs.readFileSync(path.join(targetDir, 'src', 'core', 'index.js'), 'utf8'), 'export const v = 2;\n');

    // 5. Sensitive files & traversal are still blocked
    const envBlocked = await fetch(`${baseUrl}/api/tool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AG-Pairing-Token': 'scaffold-token' },
      body: JSON.stringify({
        tool: 'write_file',
        args: { path: '.env', content: 'SECRET=1' },
      }),
    });
    assert.equal(envBlocked.status, 403);

    // 6. Remote /mcp remains strictly read-only even when allowWrite is true
    const mcpWrite = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'write_file', arguments: { path: 'x.txt', content: 'hi' } },
      }),
    });
    const mcpJson = await mcpWrite.json();
    assert.equal(mcpJson.result.isError, true);
    assert.match(mcpJson.result.content[0].text, /READ_ONLY_MCP/);
  } finally {
    await bridge.close();
    fs.rmSync(baseTmp, { recursive: true, force: true });
  }
});
