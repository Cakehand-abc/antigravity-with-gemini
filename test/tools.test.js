import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveWorkspaceRoot } from '../src/workspace/security.js';
import { createWorkspaceToolkit } from '../src/workspace/tools.js';

function createTempGitWorkspace() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-tools-'));
  execFileSync('git', ['init'], { cwd: tmpDir, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpDir, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: tmpDir, windowsHide: true });

  fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, 'node_modules', 'pkg', 'index.js'), 'ignored', 'utf8');
  fs.writeFileSync(path.join(tmpDir, '.env'), 'API_KEY=supersecret', 'utf8');
  fs.writeFileSync(
    path.join(tmpDir, 'src', 'hello.js'),
    'export function greet(name) {\n  return `Hello ${name}`;\n}\n',
    'utf8',
  );

  execFileSync('git', ['add', 'src/hello.js'], { cwd: tmpDir, windowsHide: true });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: tmpDir, windowsHide: true });

  // Unstaged modification for git_diff
  fs.writeFileSync(
    path.join(tmpDir, 'src', 'hello.js'),
    'export function greet(name) {\n  return `Hi ${name}!`;\n}\n',
    'utf8',
  );

  return tmpDir;
}

test('workspace toolkit lists, reads, searches, and inspects git safely', async () => {
  const tmpDir = createTempGitWorkspace();
  try {
    const root = resolveWorkspaceRoot(tmpDir);
    const toolkit = createWorkspaceToolkit(root);

    const info = await toolkit.executeTool('workspace_info', {});
    assert.equal(info.isGitRepo, true);
    assert.equal(info.mode, 'read-only');

    const tree = await toolkit.executeTool('list_tree', { maxDepth: 3 });
    const paths = tree.entries.map((e) => e.path);
    assert.ok(paths.includes('src/hello.js'));
    assert.ok(!paths.some((p) => p.includes('node_modules')));
    assert.ok(!paths.some((p) => p.includes('.env')));

    const file = await toolkit.executeTool('read_file', {
      path: 'src/hello.js',
      startLine: 1,
      endLine: 3,
    });
    assert.match(file.content, /1: export function greet/);
    assert.match(file.content, /2:   return `Hi/);

    const search = await toolkit.executeTool('search_code', { query: 'greet' });
    assert.equal(search.count, 1);
    assert.equal(search.matches[0].path, 'src/hello.js');

    const status = await toolkit.executeTool('git_status', {});
    assert.equal(status.isGitRepo, true);
    assert.match(status.output, /src\/hello\.js/);
    assert.ok(!status.output.includes('.env'));

    const diff = await toolkit.executeTool('git_diff', {});
    assert.match(diff.output, /-  return `Hello \$\{name\}`;/);
    assert.match(diff.output, /\+  return `Hi \$\{name\}!`;/);

    const log = await toolkit.executeTool('git_log', { limit: 5 });
    assert.match(log.output, /init/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
