import crypto from 'node:crypto';
import { WorkspaceSecurityError } from '../workspace/security.js';

const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

function jsonRpcResult(id, result) {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

function jsonRpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: err,
  };
}

export function createMcpHandler({ toolkit: initialToolkit }) {
  let toolkit = initialToolkit;
  const sessions = new Map();

  async function processMessage(msg, sessionId) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return {
        status: 400,
        body: jsonRpcError(msg?.id, -32600, 'Invalid JSON-RPC 2.0 Request'),
      };
    }

    const isNotification = msg.id === undefined || msg.id === null;

    if (msg.method === 'notifications/initialized' || msg.method.startsWith('notifications/')) {
      return { status: 202, body: null };
    }

    if (msg.method === 'initialize') {
      const requestedVersion = msg.params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOLS.includes(requestedVersion)
        ? requestedVersion
        : SUPPORTED_PROTOCOLS[0];
      const newSessionId = sessionId || crypto.randomUUID();
      sessions.set(newSessionId, {
        createdAt: Date.now(),
        protocolVersion,
        clientInfo: msg.params?.clientInfo ?? null,
      });

      return {
        status: 200,
        sessionId: newSessionId,
        body: jsonRpcResult(msg.id, {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'antigravity-with-gemini',
            version: '0.1.0',
          },
          instructions:
            'Read-only workspace MCP bridge. Inspect files, search code, and read git diffs; never modify workspace files directly.',
        }),
      };
    }

    if (msg.method === 'ping') {
      return { status: 200, body: jsonRpcResult(msg.id, {}) };
    }

    if (msg.method === 'tools/list') {
      return {
        status: 200,
        body: jsonRpcResult(msg.id, {
          tools: toolkit.readOnlyDefinitions || toolkit.definitions,
        }),
      };
    }

    if (msg.method === 'tools/call') {
      const toolName = msg.params?.name;
      const toolArgs = msg.params?.arguments ?? {};
      if (!toolName || typeof toolName !== 'string') {
        return {
          status: 200,
          body: jsonRpcError(msg.id, -32602, 'Invalid params: tool `name` is required.'),
        };
      }
      if (toolName === 'create_dir' || toolName === 'write_file') {
        return {
          status: 200,
          body: jsonRpcResult(msg.id, {
            content: [{ type: 'text', text: '[READ_ONLY_MCP] Write tools are only available via local Chrome Extension bridge.' }],
            isError: true,
          }),
        };
      }

      try {
        const result = await toolkit.executeTool(toolName, toolArgs);
        return {
          status: 200,
          body: jsonRpcResult(msg.id, {
            content: [
              {
                type: 'text',
                text: JSON.stringify(result, null, 2),
              },
            ],
            structuredContent: result,
            isError: false,
          }),
        };
      } catch (err) {
        const isSecurity = err instanceof WorkspaceSecurityError;
        return {
          status: 200,
          body: jsonRpcResult(msg.id, {
            content: [
              {
                type: 'text',
                text: `${isSecurity ? `[${err.code}] ` : ''}${err.message}`,
              },
            ],
            isError: true,
          }),
        };
      }
    }

    if (isNotification) {
      return { status: 202, body: null };
    }

    return {
      status: 200,
      body: jsonRpcError(msg.id, -32601, `Method not found: ${msg.method}`),
    };
  }

  async function handleHttp(req, res, bodyText) {
    if (req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id'];
      if (sid && typeof sid === 'string') {
        sessions.delete(sid);
      }
      res.writeHead(204);
      return res.end();
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST, DELETE' });
      return res.end('Method Not Allowed: Streamable HTTP MCP requires POST /mcp');
    }

    let parsed;
    try {
      parsed = JSON.parse(bodyText || '{}');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(jsonRpcError(null, -32700, 'Parse error')));
    }

    const incomingSessionId = typeof req.headers['mcp-session-id'] === 'string'
      ? req.headers['mcp-session-id']
      : undefined;

    if (Array.isArray(parsed)) {
      const responses = [];
      let outSessionId = incomingSessionId;
      for (const item of parsed) {
        const out = await processMessage(item, outSessionId);
        if (out.sessionId) outSessionId = out.sessionId;
        if (out.body !== null) responses.push(out.body);
      }
      if (responses.length === 0) {
        res.writeHead(202);
        return res.end();
      }
      const headers = { 'Content-Type': 'application/json; charset=utf-8' };
      if (outSessionId) headers['Mcp-Session-Id'] = outSessionId;
      res.writeHead(200, headers);
      return res.end(JSON.stringify(responses));
    }

    const out = await processMessage(parsed, incomingSessionId);
    if (out.status === 202 && out.body === null) {
      res.writeHead(202);
      return res.end();
    }
    const headers = { 'Content-Type': 'application/json; charset=utf-8' };
    if (out.sessionId) headers['Mcp-Session-Id'] = out.sessionId;
    res.writeHead(out.status, headers);
    return res.end(JSON.stringify(out.body));
  }

  return {
    handleHttp,
    setToolkit(nextToolkit) {
      toolkit = nextToolkit;
    },
  };
}
