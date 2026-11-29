#!/usr/bin/env node
import crypto from 'node:crypto';
import path from 'node:path';
import { createBridgeServer } from './bridge/http-server.js';
import { startCloudflaredTunnel } from './tunnel/cloudflared.js';

function parseArgs(argv) {
  const opts = {
    workspace: process.cwd(),
    port: 4789,
    host: '127.0.0.1',
    token: null,
    mcpAuth: true,
    tunnel: false,
    init: false,
    allowWrite: false,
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
  }
  return opts;
}

function printHelp() {
  console.log(`antigravity-with-gemini — Workspace bridge for Gemini Web + Antigravity

Usage:
  node src/cli.js [options]

Options:
  -w, --workspace <dir>   Target workspace directory (default: current directory)
      --init              Create the workspace directory if it does not exist yet
      --allow-write       Allow Gemini (via local Chrome Extension) to create dirs & new files;
                          modifying existing files still requires explicit user approval
  -p, --port <port>       Local HTTP port (default: 4789)
      --host <host>       Bind host (default: 127.0.0.1)
      --token <secret>    Custom local pairing token for Chrome Extension
      --no-mcp-auth       Disable OAuth 2.1 on /mcp (for local devmode testing only)
      --tunnel            Start a cloudflared quick tunnel for /mcp
  -h, --help              Show this help message
`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const pairingToken = opts.token || crypto.randomBytes(20).toString('hex');
  const bridge = createBridgeServer({
    workspaceDir: path.resolve(opts.workspace),
    pairingToken,
    mcpAuth: opts.mcpAuth,
    initWorkspace: opts.init,
    allowWrite: opts.allowWrite,
  });

  const { host, port } = await bridge.listen(opts.port, opts.host);
  const localBase = `http://${host}:${port}`;

  console.log('==============================================================');
  console.log(` antigravity-with-gemini (${opts.allowWrite ? 'Read + Scaffold-Write' : 'Read-Only'} Bridge)`);
  console.log('==============================================================');
  console.log(` Workspace      : ${bridge.workspaceRoot}`);
  console.log(` Local Server   : ${localBase}`);
  console.log(` Write Policy   : ${opts.allowWrite ? 'create_dir & new write_file auto; overwrite requires approval' : 'strictly read-only'}`);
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
      console.log(` [Mode A] Public MCP URL (for gemini.google.com/devmode):`);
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
