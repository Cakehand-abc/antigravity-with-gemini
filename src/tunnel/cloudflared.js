import { spawn } from 'node:child_process';

const TUNNEL_URL_REGEX = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

export function startCloudflaredTunnel(localPort, { timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'cloudflared',
      ['tunnel', '--url', `http://127.0.0.1:${localPort}`, '--no-autoupdate'],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    let settled = false;
    let logs = '';

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`Timed out waiting for cloudflared tunnel URL.\nLogs:\n${logs}`));
      }
    }, timeoutMs);

    function onChunk(chunk) {
      const text = chunk.toString('utf8');
      logs += text;
      const match = text.match(TUNNEL_URL_REGEX);
      if (match && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({
          url: match[0],
          stop() {
            if (!child.killed) child.kill();
          },
        });
      }
    }

    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (err.code === 'ENOENT') {
          reject(
            new Error(
              'cloudflared binary not found in PATH. Install it (e.g. `winget install Cloudflare.cloudflared`) or run without --tunnel when using the Chrome Extension mode.',
            ),
          );
        } else {
          reject(err);
        }
      }
    });

    child.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`cloudflared exited early (code ${code}).\nLogs:\n${logs}`));
      }
    });
  });
}
