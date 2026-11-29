import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isSensitivePath,
  resolvePlanSavePath,
  resolveSafePath,
  resolveWorkspaceRoot,
  WorkspaceSecurityError,
} from '../src/workspace/security.js';

test('isSensitivePath blocks secrets while allowing env templates', () => {
  assert.equal(isSensitivePath('.env'), true);
  assert.equal(isSensitivePath('.env.local'), true);
  assert.equal(isSensitivePath('config/server.key'), true);
  assert.equal(isSensitivePath('certs/cert.pem'), true);
  assert.equal(isSensitivePath('.git/config'), true);
  assert.equal(isSensitivePath('secrets.json'), true);

  assert.equal(isSensitivePath('.env.example'), false);
  assert.equal(isSensitivePath('.env.template'), false);
  assert.equal(isSensitivePath('src/index.js'), false);
});

test('resolveSafePath blocks traversal and sensitive files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sec-'));
  const outsideFile = path.join(os.tmpdir(), 'ag-outside.txt');
  fs.writeFileSync(outsideFile, 'outside', 'utf8');

  try {
    const root = resolveWorkspaceRoot(tmpDir);
    fs.writeFileSync(path.join(root, '.env'), 'SECRET=123', 'utf8');
    fs.writeFileSync(path.join(root, '.env.example'), 'SECRET=', 'utf8');
    fs.writeFileSync(path.join(root, 'app.js'), 'console.log(1);', 'utf8');

    assert.throws(
      () => resolveSafePath(root, '../ag-outside.txt'),
      (err) => err instanceof WorkspaceSecurityError && err.code === 'OUT_OF_BOUNDS',
    );

    assert.throws(
      () => resolveSafePath(root, '.env'),
      (err) => err instanceof WorkspaceSecurityError && err.code === 'SENSITIVE_FILE',
    );

    const example = resolveSafePath(root, '.env.example');
    assert.equal(example.relPath, '.env.example');

    const app = resolveSafePath(root, 'app.js');
    assert.equal(app.relPath, 'app.js');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideFile, { force: true });
  }
});

test('resolvePlanSavePath keeps plans inside .agents/plans', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-plan-'));
  try {
    const root = resolveWorkspaceRoot(tmpDir);
    const saved = resolvePlanSavePath(root, '../../evil-plan');
    assert.ok(saved.startsWith(path.join(root, '.agents', 'plans')));
    assert.ok(saved.endsWith('.md'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
