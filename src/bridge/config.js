import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function getStateDir() {
  return process.env.AG_GEMINI_HOME
    ? path.resolve(process.env.AG_GEMINI_HOME)
    : path.join(os.homedir(), '.ag-gemini');
}

export function getConfigPath() {
  return path.join(getStateDir(), 'config.json');
}

export function getPidPath() {
  return path.join(getStateDir(), 'bridge.pid');
}

export function getLogPath() {
  return path.join(getStateDir(), 'bridge.log');
}

export function loadConfig() {
  const cfgPath = getConfigPath();
  let data = {};
  if (fs.existsSync(cfgPath)) {
    try {
      data = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    } catch {
      data = {};
    }
  }
  if (!data.pairingToken || typeof data.pairingToken !== 'string') {
    data.pairingToken = crypto.randomBytes(20).toString('hex');
    saveConfig(data);
  }
  if (!Array.isArray(data.recentWorkspaces)) {
    data.recentWorkspaces = [];
  }
  return data;
}

export function saveConfig(next) {
  const dir = getStateDir();
  fs.mkdirSync(dir, { recursive: true });
  const cfgPath = getConfigPath();
  fs.writeFileSync(cfgPath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  return next;
}

export function recordWorkspaceUsage(workspaceRoot, allowWrite) {
  const cfg = loadConfig();
  const recent = [
    workspaceRoot,
    ...(cfg.recentWorkspaces || []).filter((p) => p !== workspaceRoot),
  ].slice(0, 8);
  return saveConfig({
    ...cfg,
    lastWorkspace: workspaceRoot,
    lastAllowWrite: Boolean(allowWrite),
    recentWorkspaces: recent,
  });
}
