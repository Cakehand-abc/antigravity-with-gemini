(() => {
  const handledToolFingerprints = new Set();

  function findPromptInput() {
    const selectors = [
      'rich-textarea div[contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"]',
      'textarea[aria-label]',
      'textarea',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function findSendButton() {
    const selectors = [
      'button[aria-label*="发送"]',
      'button[aria-label*="Send"]',
      'button.send-button',
      'button[data-test-id="send-button"]',
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
        return btn;
      }
    }
    return null;
  }

  function insertPromptText(text, autoSend = false) {
    const input = findPromptInput();
    if (!input) {
      return { ok: false, error: 'Could not find Gemini prompt input on this page.' };
    }

    input.focus();
    if (input.tagName === 'TEXTAREA') {
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      // Clear existing text safely without HTML injection
      while (input.firstChild) {
        input.removeChild(input.firstChild);
      }
      const lines = text.split('\n');
      for (const line of lines) {
        const p = document.createElement('p');
        p.textContent = line || '\u200B';
        input.appendChild(p);
      }
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }

    if (autoSend) {
      setTimeout(() => {
        const btn = findSendButton();
        if (btn) btn.click();
      }, 250);
    }
    return { ok: true };
  }

  function getModelResponseElements() {
    const selectors = [
      'model-response message-content',
      'model-response .markdown',
      '.model-response-text',
      '[data-message-author-role="model"]',
    ];
    for (const sel of selectors) {
      const nodes = Array.from(document.querySelectorAll(sel));
      if (nodes.length > 0) return nodes;
    }
    return [];
  }

  function getLatestResponseText() {
    const nodes = getModelResponseElements();
    if (nodes.length === 0) return '';
    const last = nodes[nodes.length - 1];
    return (last.innerText || last.textContent || '').trim();
  }

  function extractToolCalls(text) {
    if (!text) return [];
    const results = [];
    const tagRegex = /<ag_tool>([\s\S]*?)<\/ag_tool>/gi;
    let match;
    while ((match = tagRegex.exec(text)) !== null) {
      const raw = match[1].trim();
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.tool === 'string') {
          results.push({ tool: parsed.tool, args: parsed.args || {}, raw });
        }
      } catch {
        // Ignore partial streaming JSON until response completes
      }
    }

    if (results.length === 0) {
      const fenceRegex = /```ag_tool\s*([\s\S]*?)```/gi;
      while ((match = fenceRegex.exec(text)) !== null) {
        const raw = match[1].trim();
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed.tool === 'string') {
            results.push({ tool: parsed.tool, args: parsed.args || {}, raw });
          }
        } catch {
          // Ignore partial streaming JSON
        }
      }
    }
    return results;
  }

  function checkForToolCalls() {
    const text = getLatestResponseText();
    if (!text) return;
    const calls = extractToolCalls(text);
    if (calls.length === 0) return;

    const latest = calls[calls.length - 1];
    const fingerprint = `${latest.tool}:${JSON.stringify(latest.args)}:${text.length}`;
    if (handledToolFingerprints.has(fingerprint)) return;
    handledToolFingerprints.add(fingerprint);

    chrome.runtime.sendMessage({
      type: 'GEMINI_TOOL_DETECTED',
      call: latest,
      allCalls: calls,
      fingerprint,
    }).catch(() => {});
  }

  let debounceTimer = null;
  const observer = new MutationObserver(() => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(checkForToolCalls, 800);
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === 'TAB_INSERT_PROMPT') {
      sendResponse(insertPromptText(message.text || '', Boolean(message.autoSend)));
      return false;
    }
    if (message?.type === 'TAB_GET_LATEST_RESPONSE') {
      const text = getLatestResponseText();
      sendResponse({
        ok: true,
        text,
        toolCalls: extractToolCalls(text),
      });
      return false;
    }
    return false;
  });
})();
