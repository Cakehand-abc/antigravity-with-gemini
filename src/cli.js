#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  getLogPath,
  getPidPath,
  loadConfig,
  recordWorkspaceUsage,
} from './bridge/config.js';
import { createBridgeServer } from './bridge/http-server.js';
import { startCloudflaredTunnel } from './tunnel/cloudflared.js';

const __filename = fileURLToPath(import.meta.url);

function parseArgs(argv) {
  const positional = [];
  const opts = {
    command: 'run',
    workspace: null,
    port: 4789,
    host: '127.0.0.1',
    token: null,
    mcpAuth: true,
    tunnel: false,
    init: false,
    allowWrite: null,
    daemon: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--workspace' || arg === '-w') opts.workspace = argv[++i];
    else if (arg === '--port' || arg === '-p') opts.port = Number(argv[++i]);
    else if (arg === '--host') opts.host = argv[++i];
    else if (arg === '--token') opts.token = argv[++i];
    else if (arg === '--no-mcp-auth') opts.mcpAuth = false;
    else if (arg === '--tunnel') opts.tunnel = true;
    else if (arg === '--init') opts.init = true;
    else if (arg === '--allow-write') opts.allowWrite = true;
    else if (arg === '--read-only') opts.allowWrite = false;
    else if (arg === '--daemon' || arg === '-d') opts.daemon = true;
    else if (!arg.startsWith('-')) positional.push(arg);
  }

  if (positional[0] === 'start' || positional[0] === 'stop' || positional[0] === 'status') {
    opts.command = positional[0];
  }
  return opts;
}

function printHelp() {
  console.log(`antigravity-with-gemini — Workspace bridge for Gemini Web + Antigravity

Usage:
  node src/cli.js [start|stop|status] [options]

Commands:
  (default)               Run bridge in foreground (or use --daemon)
  start                   Start bridge silently in background (no terminal window needed)
  stop                    Stop the background bridge
  status                  Check background bridge status and show Pairing Token

Options:
  -w, --workspace <dir>   Target workspace directory (defaults to last used or cwd)
      --init              Create workspace directory if it does not exist yet
      --allow-write       Allow Gemini (via Chrome Extension) to create dirs & new files;
                          modifying existing files still requires explicit user approval
      --read-only         Force strictly read-only mode
  -p, --port <port>       Local HTTP port (default: 4789)
      --host <host>       Bind host (default: 127.0.0.1)
      --token <secret>    Override persistent Pairing Token
      --no-mcp-auth       Disable OAuth 2.1 on /mcp (for local devmode testing only)
      --tunnel            Start a cloudflared quick tunnel for /mcp
  -h, --help              Show this help message
`);
}

function isProcessAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readPidFile() {
  const pidPath = getPidPath();
  if (!fs.existsSync(pidPath)) return null;
  const raw = fs.readFileSync(pidPath, 'utf8').trim();
  const pid = Number(raw);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

async function fetchHealth(host, port) {
  try {
    const res = await fetch(`http://${host}:${port}/api/health`);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function handleStatus(opts) {
  const cfg = loadConfig();
  const pid = readPidFile();
  const alive = isProcessAlive(pid);
  const health = await fetchHealth(opts.host, opts.port);

  console.log(`Running        : ${health ? 'YES' : alive ? 'STARTING' : 'NO'}`);
  if (pid) console.log(`PID            : ${pid}${alive ? '' : ' (stale)'}`);
  if (health) {
    console.log(`Workspace      : ${health.workspacePath || health.projectName}`);
    console.log(`Write Policy   : ${health.allowWrite ? 'create_dir & new write_file auto; overwrite requires approval' : 'strictly read-only'}`);
  }
  console.log(`Bridge URL     : http://${opts.host}:${opts.port}`);
  console.log(`Pairing Token  : ${opts.token || cfg.pairingToken}`);
}

async function handleStop() {
  const pid = readPidFile();
  const pidPath = getPidPath();
  if (!pid || !isProcessAlive(pid)) {
    if (fs.existsSync(pidPath)) fs.unlinkSync(pidPath);
    console.log('No running background bridge found.');
    return;
  }
  try {
    process.kill(pid);
    if (fs.existsSync(pidPath)) fs.unlinkSync(pidPath);
    console.log(`Stopped background bridge (PID ${pid}).`);
  } catch (err) {
    console.error(`Failed to stop PID ${pid}: ${err.message}`);
    process.exit(1);
  }
}

async function handleStartDaemon(opts) {
  const cfg = loadConfig();
  const existingPid = readPidFile();
  const existingHealth = await fetchHealth(opts.host, opts.port);
  if (existingHealth || isProcessAlive(existingPid)) {
    console.log('Bridge is already running in background!');
    await handleStatus(opts);
    return;
  }

  const targetWorkspace = opts.workspace
    ? path.resolve(opts.workspace)
    : cfg.lastWorkspace && fs.existsSync(cfg.lastWorkspace)
      ? cfg.lastWorkspace
      : process.cwd();
  const allowWrite = opts.allowWrite !== null ? opts.allowWrite : Boolean(cfg.lastAllowWrite);

  const childArgs = [
    __filename,
    '--workspace',
    targetWorkspace,
    '--port',
    String(opts.port),
    '--host',
    opts.host,
    '--token',
    opts.token || cfg.pairingToken,
  ];
  if (opts.init) childArgs.push('--init');
  if (allowWrite) childArgs.push('--allow-write');
  if (!opts.mcpAuth) childArgs.push('--no-mcp-auth');

  const logPath = getLogPath();
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const outFd = fs.openSync(logPath, 'a');

  const child = spawn(process.execPath, childArgs, {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', outFd, outFd],
  });
  child.unref();
  fs.writeFileSync(getPidPath(), String(child.pid), 'utf8');

  // Wait briefly for server readiness
  let ready = null;
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 150));
    ready = await fetchHealth(opts.host, opts.port);
    if (ready) break;
  }

  console.log('==============================================================');
  console.log(' antigravity-with-gemini started in background!');
  console.log('==============================================================');
  console.log(` PID            : ${child.pid}`);
  console.log(` Workspace      : ${ready?.workspacePath || targetWorkspace}`);
  console.log(` Bridge URL     : http://${opts.host}:${opts.port}`);
  console.log(` Pairing Token  : ${opts.token || cfg.pairingToken}`);
  console.log(` Log File       : ${logPath}`);
  console.log('==============================================================');
  console.log(' You can close this window now. Switch projects anytime in Chrome Side Panel.');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  if (opts.command === 'status') {
    await handleStatus(opts);
    return;
  }
  if (opts.command === 'stop') {
    await handleStop();
    return;
  }
  if (opts.command === 'start' || opts.daemon) {
    await handleStartDaemon(opts);
    return;
  }

  const cfg = loadConfig();
  const pairingToken = opts.token || cfg.pairingToken;
  const targetWorkspace = opts.workspace
    ? path.resolve(opts.workspace)
    : cfg.lastWorkspace && fs.existsSync(cfg.lastWorkspace)
      ? cfg.lastWorkspace
      : process.cwd();
  const allowWrite = opts.allowWrite !== null ? opts.allowWrite : Boolean(cfg.lastAllowWrite);

  const bridge = createBridgeServer({
    workspaceDir: targetWorkspace,
    pairingToken,
    mcpAuth: opts.mcpAuth,
    initWorkspace: opts.init,
    allowWrite,
  });

  const { host, port } = await bridge.listen(opts.port, opts.host);
  recordWorkspaceUsage(bridge.workspaceRoot, allowWrite);
  const localBase = `http://${host}:${port}`;

  console.log('==============================================================');
  console.log(` antigravity-with-gemini (${allowWrite ? 'Read + Scaffold-Write' : 'Read-Only'} Bridge)`);
  console.log('==============================================================');
  console.log(` Workspace      : ${bridge.workspaceRoot}`);
  console.log(` Local Server   : ${localBase}`);
  console.log(` Write Policy   : ${allowWrite ? 'create_dir & new write_file auto; overwrite requires approval' : 'strictly read-only'}`);
  console.log('');
  console.log(' [Mode B] Chrome Extension on gemini.google.com (Works everywhere):');
  console.log(`   Bridge URL   : ${localBase}`);
  console.log(`   Pairing Token: ${bridge.pairingToken}`);
  console.log('');

  let tunnelHandle = null;
  if (opts.tunnel) {
    try {
      console.log(' Starting cloudflared tunnel...');
      tunnelHandle = await startCloudflaredTunnel(port);
      bridge.setPublicUrl(tunnelHandle.url);
      console.log(' [Mode A] Public MCP URL (for gemini.google.com/devmode):');
      console.log(`   ${tunnelHandle.url}/mcp`);
      console.log(`   OAuth Auth   : ${opts.mcpAuth ? 'Enabled (OAuth 2.1 + PKCE + DCR)' : 'Disabled'}`);
    } catch (err) {
      console.error(` Tunnel startup failed: ${err.message}`);
    }
  } else {
    console.log(` [Mode A] Local MCP URL: ${localBase}/mcp (pass --tunnel for HTTPS public URL)`);
  }
  console.log('==============================================================');
  console.log(' Press Ctrl+C to stop.');

  const shutdown = async () => {
    if (tunnelHandle) tunnelHandle.stop();
    await bridge.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(`Startup failed: ${err.message}`);
  process.exit(1);
});
