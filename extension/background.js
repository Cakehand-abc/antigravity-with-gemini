chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('setPanelBehavior failed:', err));

const DEFAULT_CONFIG = {
  bridgeUrl: 'http://127.0.0.1:4789',
  pairingToken: '',
};

async function getConfig() {
  const stored = await chrome.storage.local.get(['bridgeUrl', 'pairingToken']);
  return {
    bridgeUrl: (stored.bridgeUrl || DEFAULT_CONFIG.bridgeUrl).replace(/\/+$/, ''),
    pairingToken: stored.pairingToken || '',
  };
}

async function callBridge(path, { method = 'GET', body = null, requireToken = true } = {}) {
  const { bridgeUrl, pairingToken } = await getConfig();
  if (requireToken && !pairingToken) {
    return { ok: false, error: 'Pairing token is not configured.' };
  }

  const headers = { 'Content-Type': 'application/json' };
  if (pairingToken) {
    headers['X-AG-Pairing-Token'] = pairingToken;
  }

  try {
    const res = await fetch(`${bridgeUrl}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    if (!res.ok) {
      return { ok: false, status: res.status, error: json?.error || `HTTP ${res.status}`, data: json };
    }
    return { ok: true, status: res.status, data: json };
  } catch (err) {
    return { ok: false, error: `Bridge unreachable (${err.message}). Is ag-gemini running?` };
  }
}

async function sendToActiveGeminiTab(message) {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs.find((t) => t.url?.startsWith('https://gemini.google.com/')) || tabs[0];
  if (!tab?.id) {
    return { ok: false, error: 'No active Gemini tab found. Open https://gemini.google.com first.' };
  }
  try {
    return await chrome.tabs.sendMessage(tab.id, message);
  } catch (err) {
    return {
      ok: false,
      error: `Cannot reach Gemini page content script (${err.message}). Reload gemini.google.com and try again.`,
    };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    switch (message?.type) {
      case 'BRIDGE_HEALTH': {
        const res = await callBridge('/api/health', { requireToken: false });
        sendResponse(res);
        break;
      }
      case 'BRIDGE_TOOLS': {
        const res = await callBridge('/api/tools');
        sendResponse(res);
        break;
      }
      case 'BRIDGE_SWITCH_WORKSPACE': {
        const res = await callBridge('/api/workspace', {
          method: 'POST',
          body: {
            path: message.path || '',
            init: Boolean(message.init),
            allowWrite: Boolean(message.allowWrite),
          },
        });
        sendResponse(res);
        break;
      }
      case 'BRIDGE_CALL_TOOL': {
        const res = await callBridge('/api/tool', {
          method: 'POST',
          body: {
            tool: message.tool,
            args: message.args || {},
            approved: Boolean(message.approved),
          },
        });
        sendResponse(res);
        break;
      }
      case 'BRIDGE_SAVE_PLAN': {
        const res = await callBridge('/api/plans', {
          method: 'POST',
          body: {
            fileName: message.fileName || 'gemini-plan.md',
            content: message.content || '',
          },
        });
        sendResponse(res);
        break;
      }
      case 'TAB_INSERT_PROMPT':
      case 'TAB_GET_LATEST_RESPONSE': {
        const res = await sendToActiveGeminiTab(message);
        sendResponse(res);
        break;
      }
      default:
        sendResponse({ ok: false, error: 'Unknown message type' });
    }
  })();
  return true;
});
