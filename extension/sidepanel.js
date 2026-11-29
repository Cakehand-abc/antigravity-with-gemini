const bridgeUrlEl = document.getElementById('bridgeUrl');
const pairingTokenEl = document.getElementById('pairingToken');
const connectBtn = document.getElementById('connectBtn');
const statusBadge = document.getElementById('statusBadge');
const workspaceInfoEl = document.getElementById('workspaceInfo');
const taskInputEl = document.getElementById('taskInput');
const injectPlanBtn = document.getElementById('injectPlanBtn');
const sendDiffBtn = document.getElementById('sendDiffBtn');
const autoRunToggle = document.getElementById('autoRunToggle');
const pendingToolBox = document.getElementById('pendingToolBox');
const scanResponseBtn = document.getElementById('scanResponseBtn');
const runPendingBtn = document.getElementById('runPendingBtn');
const planFileNameEl = document.getElementById('planFileName');
const savePlanBtn = document.getElementById('savePlanBtn');
const logBox = document.getElementById('logBox');

let pendingCall = null;
let allowCreateMode = false;
const executedFingerprints = new Set();
const READ_ONLY_TOOLS = new Set([
  'workspace_info',
  'list_tree',
  'read_file',
  'search_code',
  'git_status',
  'git_diff',
  'git_log',
]);

function log(msg) {
  const time = new Date().toLocaleTimeString();
  logBox.textContent = `[${time}] ${msg}`;
}

function setConnectedState(ok, info) {
  if (ok) {
    statusBadge.textContent = '已连接';
    statusBadge.className = 'badge connected';
    const branch = info?.gitBranch ? ` (${info.gitBranch})` : '';
    const dirty = typeof info?.dirtyFilesCount === 'number' ? ` · ${info.dirtyFilesCount} dirty` : '';
    allowCreateMode = Boolean(info?.allowCreate);
    const modeLabel = allowCreateMode ? '只读+新建骨架(禁修改)' : '只读模式';
    workspaceInfoEl.textContent = `工作区: ${info?.projectName || 'unknown'}${branch}${dirty} [${modeLabel}]`;
    workspaceInfoEl.className = 'meta';
  } else {
    statusBadge.textContent = '未连接';
    statusBadge.className = 'badge disconnected';
    allowCreateMode = false;
    workspaceInfoEl.textContent = info || '尚未连接本地工作区';
    workspaceInfoEl.className = 'meta muted';
  }
}

async function init() {
  const saved = await chrome.storage.local.get(['bridgeUrl', 'pairingToken', 'autoRunReadOnly']);
  if (saved.bridgeUrl) bridgeUrlEl.value = saved.bridgeUrl;
  if (saved.pairingToken) pairingTokenEl.value = saved.pairingToken;
  autoRunToggle.checked = Boolean(saved.autoRunReadOnly);

  if (saved.pairingToken) {
    await refreshConnection();
  }
}

async function refreshConnection() {
  const res = await chrome.runtime.sendMessage({ type: 'BRIDGE_TOOLS' });
  if (!res?.ok) {
    setConnectedState(false, res?.error || '连接失败');
    return null;
  }
  setConnectedState(true, res.data.workspace);
  log('已连接到本地只读 Bridge');
  return res.data;
}

connectBtn.addEventListener('click', async () => {
  await chrome.storage.local.set({
    bridgeUrl: bridgeUrlEl.value.trim() || 'http://127.0.0.1:4789',
    pairingToken: pairingTokenEl.value.trim(),
  });
  await refreshConnection();
});

autoRunToggle.addEventListener('change', async () => {
  await chrome.storage.local.set({ autoRunReadOnly: autoRunToggle.checked });
});

injectPlanBtn.addEventListener('click', async () => {
  const treeRes = await chrome.runtime.sendMessage({
    type: 'BRIDGE_CALL_TOOL',
    tool: 'list_tree',
    args: { maxDepth: 2, maxEntries: 120 },
  });
  if (!treeRes?.ok) {
    log(treeRes?.error || '获取目录树失败');
    return;
  }
  const statusRes = await chrome.runtime.sendMessage({
    type: 'BRIDGE_CALL_TOOL',
    tool: 'git_status',
    args: {},
  });

  const treeLines = (treeRes.data.result.entries || [])
    .map((e) => (e.type === 'dir' ? `  ${e.path}` : `  ${e.path} (${e.size}B)`))
    .join('\n');

  const taskText = taskInputEl.value.trim() || '请先了解当前项目，然后等待我的具体规划任务。';

  const createToolsDoc = allowCreateMode
    ? [
        '- create_dir: {"path":"<new_dir_path>"} (仅创建新目录)',
        '- create_file: {"path":"<new_file_path>","content":"..."} (仅创建新文件，严禁覆盖已有文件)',
      ]
    : [];

  const roleSummary = allowCreateMode
    ? '你现在担任本地项目的【架构规划、项目骨架初始化与代码审查大脑】，修改已有代码和运行测试将由 Antigravity 完成。'
    : '你现在担任本地项目的【架构规划与代码审查大脑】，本地修改和执行将由 Antigravity 完成。';

  const permissionSummary = allowCreateMode
    ? '你可以读取项目、并在需要初始化骨架时新建目录或全新文件，但严禁覆盖/修改任何已有文件，也没有执行终端命令的权限。'
    : '你没有直接写文件或执行命令的权限，';

  const prompt = [
    roleSummary,
    `${permissionSummary}你可以通过输出如下格式向我的本地桥接器发起工具请求（每次建议请求 1 个最关键的工具）：`,
    '<ag_tool>{"tool":"read_file","args":{"path":"src/cli.js","startLine":1,"endLine":120}}</ag_tool>',
    '',
    '可用的工具：',
    '- list_tree: {"path":".","maxDepth":3,"maxEntries":200}',
    '- read_file: {"path":"<relative_path>","startLine":1,"endLine":200}',
    '- search_code: {"query":"<text_or_regex>","path":".","regex":false,"maxResults":40}',
    '- git_status: {}',
    '- git_diff: {"staged":false,"statOnly":false}',
    '- git_log: {"limit":15}',
    ...createToolsDoc,
    '',
    '工作规范：',
    '1. 在充分阅读相关文件之前，不要猜测代码细节；先用 <ag_tool> 按需读取关键文件。',
    '2. 信息足够后，输出清晰、分步的 Markdown 实施计划（包含目标文件、改动思路、验证命令），不要输出多余的 <ag_tool>。',
    '',
    '当前工作区概览：',
    '```text',
    treeLines || '(empty)',
    '```',
    statusRes?.ok && statusRes.data.result?.output
      ? `\nGit Status:\n\`\`\`text\n${statusRes.data.result.output}\n\`\`\``
      : '',
    '',
    `本次任务：${taskText}`,
  ].join('\n');

  const tabRes = await chrome.runtime.sendMessage({
    type: 'TAB_INSERT_PROMPT',
    text: prompt,
    autoSend: false,
  });
  log(tabRes?.ok ? '已将规划协议和项目结构填入 Gemini 输入框，请确认发送。' : tabRes?.error);
});

sendDiffBtn.addEventListener('click', async () => {
  const diffRes = await chrome.runtime.sendMessage({
    type: 'BRIDGE_CALL_TOOL',
    tool: 'git_diff',
    args: { staged: false, statOnly: false },
  });
  if (!diffRes?.ok) {
    log(diffRes?.error || '获取 git diff 失败');
    return;
  }

  const prompt = [
    '本地编码 Agent（Antigravity）已经完成修改，请作为独立 Reviewer 对以下 `git diff` 进行严格审查（必要时可继续发 `<ag_tool>` 读取完整上下文文件）：',
    '重点检查：逻辑 Bug、边界条件、安全隐患、遗漏测试。',
    '```diff',
    diffRes.data.result.output,
    '```',
  ].join('\n');

  const tabRes = await chrome.runtime.sendMessage({
    type: 'TAB_INSERT_PROMPT',
    text: prompt,
    autoSend: false,
  });
  log(tabRes?.ok ? '已将 git diff 填入 Gemini 输入框。' : tabRes?.error);
});

function setPendingCall(call) {
  pendingCall = call;
  if (!call) {
    pendingToolBox.textContent = '未检测到待执行的 <ag_tool> 请求。';
    runPendingBtn.disabled = true;
    return;
  }
  pendingToolBox.textContent = JSON.stringify(call, null, 2);
  runPendingBtn.disabled = false;
}

async function executeAndReply(call, autoSend = false) {
  if (!call) return;
  const res = await chrome.runtime.sendMessage({
    type: 'BRIDGE_CALL_TOOL',
    tool: call.tool,
    args: call.args || {},
  });

  const payloadText = res?.ok
    ? JSON.stringify(res.data.result, null, 2)
    : `ERROR: ${res?.error || 'Tool call failed'}`;

  const reply = [
    `本地只读工具 \`${call.tool}\` 返回结果：`,
    '```json',
    payloadText,
    '```',
    '请基于以上结果继续分析；如需读取更多文件请继续输出 `<ag_tool>`，信息足够请输出最终执行计划。',
  ].join('\n');

  const tabRes = await chrome.runtime.sendMessage({
    type: 'TAB_INSERT_PROMPT',
    text: reply,
    autoSend,
  });
  log(tabRes?.ok ? `已执行 ${call.tool} 并回填到 Gemini` : tabRes?.error);
  setPendingCall(null);
}

scanResponseBtn.addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: 'TAB_GET_LATEST_RESPONSE' });
  if (!res?.ok) {
    log(res?.error || '读取 Gemini 回复失败');
    return;
  }
  if (res.toolCalls && res.toolCalls.length > 0) {
    const latest = res.toolCalls[res.toolCalls.length - 1];
    setPendingCall(latest);
    log(`检测到工具请求: ${latest.tool}`);
  } else {
    setPendingCall(null);
    log('最新回复中没有 <ag_tool> 请求');
  }
});

runPendingBtn.addEventListener('click', async () => {
  if (!pendingCall) return;
  await executeAndReply(pendingCall, false);
});

savePlanBtn.addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: 'TAB_GET_LATEST_RESPONSE' });
  if (!res?.ok || !res.text) {
    log(res?.error || '未读取到 Gemini 最新回复内容');
    return;
  }
  const saveRes = await chrome.runtime.sendMessage({
    type: 'BRIDGE_SAVE_PLAN',
    fileName: planFileNameEl.value.trim() || 'gemini-plan.md',
    content: res.text,
  });
  if (saveRes?.ok) {
    log(`已保存到 ${saveRes.data.savedPath}，现在可以让 Antigravity 按此计划执行！`);
  } else {
    log(saveRes?.error || '保存计划失败');
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'GEMINI_TOOL_DETECTED' && message.call) {
    if (executedFingerprints.has(message.fingerprint)) return;
    setPendingCall(message.call);
    if (autoRunToggle.checked && READ_ONLY_TOOLS.has(message.call.tool)) {
      executedFingerprints.add(message.fingerprint);
      executeAndReply(message.call, true);
    } else if (autoRunToggle.checked) {
      log(`检测到新建操作 ${message.call.tool}，请手动点击“执行并回填 Gemini”确认。`);
    }
  }
});

init();
