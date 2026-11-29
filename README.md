# Antigravity with Gemini

> **Gemini Web thinks. Antigravity works.**  
> 让网页版 **Gemini（`gemini.google.com`）** 担任项目的架构规划与独立 Code Review 大脑，把代码修改、命令执行与测试验证保留在本地 **Antigravity** 中安全完成。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20.0.0-green.svg)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg)](#)

---

## 目录

- [这个项目能帮你完成哪些事？](#这个项目能帮你完成哪些事)
- [整体架构与双模式设计](#整体架构与双模式设计)
- [详细使用教程（Mode B：Chrome 扩展，立即可用）](#详细使用教程mode-bchrome-扩展立即可用)
  - [第一步：准备环境与启动本地 Bridge](#第一步准备环境与启动本地-bridge)
  - [第二步：安装并配对 Chrome 扩展](#第二步安装并配对-chrome-扩展)
  - [第三步：让 Gemini Web 读代码并制定计划](#第三步让-gemini-web-读代码并制定计划)
  - [第四步：保存计划并交给 Antigravity 执行](#第四步保存计划并交给-antigravity-执行)
  - [第五步：让 Gemini Web 做独立 Code Review](#第五步让-gemini-web-做独立-code-review)
- [进阶模式（Mode A：官方 MCP + OAuth 2.1 + `devmode`）](#进阶模式mode-a官方-mcp--oauth-21--devmode)
- [安装 Antigravity 配套 Skill](#安装-antigravity-配套-skill)
- [只读工具清单与安全边界](#只读工具清单与安全边界)
- [CLI 参数速查](#cli-参数速查)
- [常见问题排查（FAQ）](#常见问题排查faq)
- [运行测试](#运行测试)
- [致谢（Acknowledgements）](#致谢acknowledgements)
- [开源许可（License）](#开源许可license)

---

## 这个项目能帮你完成哪些事？

在日常 AI 辅助编程中，最昂贵、最消耗本地 Agent 配额与上下文窗口的往往不是“敲代码”，而是**前期读仓库、推敲架构方案、反复改需求，以及改完后的交叉审查**。本项目把这两部分工作清晰拆开：

1. **充分利用网页版 Gemini 订阅额度（Google AI Pro / Ultra）**
   * 把长对话、需求拆解、架构权衡、技术选型留在 `gemini.google.com` 网页版完成；
   * 把 Antigravity 的高质量编码配额和上下文空间省下来，专注用来精准改代码、跑测试和修 Bug。
2. **大型重构与跨模块功能规划（不瞎猜、不传全库）**
   * Gemini 不会一次性把你整个仓库吞进聊天框，而是像人类架构师一样，先看目录树和 `git status`，再按需调用 `search_code`、`read_file(startLine, endLine)` 精准读取真正相关的几段源码，最后输出分步可落地的实施方案。
3. **独立的第三方 Code Review（避免“自己审自己”）**
   * 当 Antigravity 改完代码并跑完测试后，你可以一键把真实的 `git diff` 发给 Gemini Web；
   * Gemini Web 还能继续按需读取完整上下文文件，帮你挑出边界条件遗漏、潜在安全问题或冗余逻辑。
4. **接手陌生 / 老旧项目的快速摸底**
   * 在新项目目录下启动只读 Bridge，让网页版 Gemini 顺着入口文件、路由、配置文件一路只读检索，快速帮你画出模块职责、数据流向和改造风险点。
5. **规划与执行的可追溯交接**
   * Gemini Web 生成的最终方案可一键保存到目标仓库的 `.agents/plans/gemini-plan.md`，Antigravity 直接读取这份计划按步骤实施，形成清晰的“规划 -> 执行 -> 审查”闭环。

---

## 整体架构与双模式设计

```mermaid
flowchart LR
    GW["Gemini Web (gemini.google.com)"]
    EXT["Chrome Side Panel 扩展 (Mode B)"]
    MCP["Streamable HTTP MCP + OAuth 2.1 (Mode A)"]
    BRIDGE["本地 Node.js 只读 Bridge (127.0.0.1:4789)"]
    WS["本地代码仓库 (Read-Only)"]
    AGY["Antigravity (读取 .agents/plans/ 并执行)"]

    GW <-->|"DOM 工具循环 (<ag_tool>)"| EXT
    EXT <-->|"Pairing Token (Loopback)"| BRIDGE
    GW <-->|"HTTPS Tunnel + OAuth 2.1"| MCP
    MCP --> BRIDGE
    BRIDGE -->|"只读工具: tree/read/search/git"| WS
    EXT -->|"一键保存计划 (.agents/plans/)"| WS
    WS <-->|"读写代码 / 运行测试"| AGY
```

考虑到不同地区和 Google 账号对 **Connected Apps / Developer Mode（`gemini.google.com/devmode`）** 的灰度进度不同，本项目内置了两种互补模式：

| 模式 | 适用场景 | 优点 | 是否需要公网穿透 |
| :--- | :--- | :--- | :--- |
| **Mode B（推荐）** | 任意 `gemini.google.com` 账号 | 无需等 Google 官方灰度、无需 `cloudflared`、数据不出局域网直连本机 | 否 |
| **Mode A** | 已开通 `gemini.google.com/devmode` 的账号 | 走官方 Streamable HTTP MCP + OAuth 2.1 标准协议 | 是（需 `cloudflared`） |

---

## 详细使用教程（Mode B：Chrome 扩展，立即可用）

### 第一步：准备环境与启动本地 Bridge

1. 确认本机已安装 **Node.js >= 20**（零额外 npm 依赖，无需 `npm install`）：
   ```powershell
   node -v
   ```
2. 获取本仓库代码：
   ```powershell
   git clone https://github.com/Cakehand-abc/antigravity-with-gemini.git
   cd antigravity-with-gemini
   ```
3. **启动本地 Bridge（推荐后台静默模式，无需一直开着黑框 CMD）**：
   * **方式 A（最省心，双击后台启动）**：双击仓库根目录的 [`启动后台Bridge.bat`](./启动后台Bridge.bat)（或运行 `node src/cli.js start`）。它会生成并**永久记住**一个固定的 `Pairing Token`，随后在后台静默运行，按任意键即可关掉黑框窗口；需要停止时双击 [`停止后台Bridge.bat`](./停止后台Bridge.bat)（或运行 `node src/cli.js stop`）。
   * **方式 B（前台指定项目启动）**：
   ```powershell
   # 已有项目（严格只读）：
   node src/cli.js --workspace E:\你的项目路径

   # 全新项目（目录不存在时自动创建，并允许 Gemini 建目录 & 新建骨架文件，改已有文件仍需你点批准）：
   node src/cli.js --workspace E:\你的新项目路径 --init --allow-write
   ```
   > **提示**：换新项目时**不需要重启 CMD 或刷新插件**，直接在 Chrome 扩展侧边栏的“切换工作区路径”里修改路径点 **切换工作区** 即可！
   启动后终端会打印类似输出（请保留该终端窗口运行）：
   ```text
   ==============================================================
    antigravity-with-gemini (Read-Only Workspace Bridge)
   ==============================================================
    Workspace      : E:\你的项目路径
    Local Server   : http://127.0.0.1:4789

    [Mode B] Chrome Extension on gemini.google.com (Works everywhere):
      Bridge URL   : http://127.0.0.1:4789
      Pairing Token: a1b2c3d4e5f6...
   ==============================================================
   ```
   > **提示**：如果想固定 Token 方便下次免复制，可加参数 `--token my-secret-token`。

### 第二步：安装并配对 Chrome 扩展

1. 打开 Chrome 浏览器，地址栏输入 `chrome://extensions/` 并回车。
2. 打开右上角的 **开发者模式（Developer mode）** 开关。
3. 点击左上角 **加载已解压的扩展程序（Load unpacked）**。
4. 选择本仓库下的 `extension` 文件夹（例如 `E:\UGit\antigravity-with-gemini\extension`）。
5. 打开网页版 Gemini：[`https://gemini.google.com/app`](https://gemini.google.com/app)。
6. 点击 Chrome 工具栏右上角的 **Antigravity with Gemini** 扩展图标，打开右侧边栏（Side Panel）：
   * **Bridge URL**：保持默认 `http://127.0.0.1:4789`（如果改了端口则同步修改）。
   * **Pairing Token**：粘贴第一步终端里显示的 `Pairing Token`。
   * 点击 **保存并连接**，顶部状态变为绿色 **已连接** 并显示项目名与 Git 分支，即配对成功。

### 第三步：让 Gemini Web 读代码并制定计划

1. 在侧边栏 **2. 发起规划 / 审查** 的输入框中写下你的任务目标，例如：
   > “我想给登录模块加上刷新 Token 的机制，先帮我梳理现有认证流程，再给出分步修改方案。”
2. 点击 **注入规划协议 + 目录树**：
   * 扩展会自动向本地 Bridge 拉取 `list_tree` 和 `git_status`，连同 `<ag_tool>` 工具调用规范一起填入 Gemini 输入框。
3. 在 Gemini 网页发送这条消息。
4. 当 Gemini 需要查看某个文件或搜索符号时，它会在回复中输出类似下面的标签：
   ```xml
   <ag_tool>{"tool":"read_file","args":{"path":"src/auth.js","startLine":1,"endLine":120}}</ag_tool>
   ```
5. 在侧边栏 **3. 只读工具调用桥** 中有两种交互方式：
   * **半自动（默认，更可控）**：扩展检测到 `<ag_tool>` 后会显示在预览框中，你确认无误后点击 **执行并回填 Gemini**，再手动点发送；
   * **全自动（推荐在熟项目使用）**：勾选右上角 **自动只读回传**，扩展会自动在本地执行只读工具、把结果填回 Gemini 输入框并自动发送，直到 Gemini 读完足够代码并输出最终 Markdown 计划。

### 第四步：保存计划并交给 Antigravity 执行

1. 当 Gemini 输出完整的分步实施计划后，在侧边栏 **4. 交接给 Antigravity** 确认文件名（默认 `gemini-plan.md`）。
2. 点击 **抓取最新计划并保存**，扩展会将其写入目标项目的 `.agents/plans/gemini-plan.md`。
3. 回到 **Antigravity**，直接对它说：
   > “请先阅读 `.agents/plans/gemini-plan.md`，核对真实代码路径和符号后按计划实施，并在完成后运行相关测试。”
4. Antigravity 会在本地安全地完成文件修改、构建和测试验证。

### 第五步：让 Gemini Web 做独立 Code Review

1. 等 Antigravity 改完代码并汇报测试通过后，回到 `gemini.google.com` 的同一个对话（它还记得刚才的设计上下文！）。
2. 点击扩展侧边栏的 **发送 git diff 供审查**，把本地真实的代码变更直接填入 Gemini 输入框并发送。
3. 如果 Gemini 觉得只看 diff 不够，它还能继续发 `<ag_tool>` 去读周边完整代码，然后给出独立 Review 意见；如果有需要调整的地方，再转给 Antigravity 修复即可。

---

## 进阶模式（Mode A：官方 MCP + OAuth 2.1 + `devmode`）

如果你的 Google 账号所在地区已经开通 [`https://gemini.google.com/devmode`](https://gemini.google.com/devmode) 或 **Settings > Connected Apps > Custom apps**：

1. 安装 Cloudflare Tunnel 客户端 [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)（Windows 可用 `winget install Cloudflare.cloudflared`）。
2. 启动带公网隧道的 Bridge：
   ```powershell
   node src/cli.js --workspace E:\你的项目路径 --tunnel
   ```
3. 终端会输出 `https://xxxx.trycloudflare.com/mcp`。
4. 打开 `https://gemini.google.com/devmode`（或 Connected Apps Custom apps），新增自定义 MCP Server，填入上述 `/mcp` 地址（传输方式选 **Streamable HTTP**），按提示完成本地弹出页面的 OAuth 2.1（PKCE + DCR）授权即可原生调用这 7 个只读工具。

> 如果仅想在 `devmode` 中快速免鉴权自测，也可加 `--no-mcp-auth` 参数关闭 `/mcp` 的 Bearer 校验（**仅限临时调试，切勿长期开启**）。

---

## 安装 Antigravity 配套 Skill

本仓库在 [`skills/gemini-planner/SKILL.md`](./skills/gemini-planner/SKILL.md) 提供了现成的 Antigravity Skill，让 Antigravity 明确知道如何衔接 `.agents/plans/gemini-plan.md` 与后续 Diff 审查：

* **单项目启用**：把 `skills/gemini-planner` 目录复制到目标项目的 `.agents/skills/gemini-planner/`；
* **全局所有项目启用**（Windows）：复制到 `C:\Users\<你的用户名>\.gemini\config\skills\gemini-planner\`。

---

## 只读工具清单与安全边界

| 工具名 | 作用 | 安全限制 |
| :--- | :--- | :--- |
| `workspace_info` | 获取项目名称、Git 分支、脏文件数量 | 仅返回摘要，不暴露本机其他路径 |
| `list_tree` | 列出目录树（默认深度 3，最多 200 项） | 自动跳过 `.git`、`node_modules`、`dist` 及敏感文件 |
| `read_file` | 按行号读取文件内容（单次最多 400 行 / 32KB） | 拦截二进制文件、越界路径与敏感文件 |
| `search_code` | 文本或正则搜索（默认最多 40 条） | 跳过超大文件（>512KB）、二进制与敏感文件 |
| `git_status` | 执行 `git status --short --branch` | 自动打码敏感文件名 |
| `git_diff` | 查看未暂存或暂存区 `git diff`（支持 `--stat`） | 自动剔除敏感文件的 diff 段，默认上限 24KB |
| `git_log` | 查看最近提交记录（默认 15 条，最多 50 条） | 仅只读查询 |

**内置安全策略**：
* **绝对只读**：MCP 与 `/api/tool` 不包含任何写文件、删文件、运行任意 shell 命令或 git commit/push 工具。
* **路径越界与符号链接防御**：所有路径经 `fs.realpathSync` 校验，禁止任何 `../` 或跨目录软链访问工作区之外的文件。
* **敏感文件拦截**：默认阻止 `.env`、`.env.*`、`.envrc`、`.npmrc`、`.pypirc`、`.netrc`、`id_rsa*`、`*.pem`、`*.key`、`*.p12`、`*.pfx`、`.git/config`、`secrets.*`、`credentials.*` 等文件（同时允许 `.env.example`、`.env.sample`、`.env.template`）。
* **计划写入隔离**：`/api/plans` 仅接受直接本机 loopback（`127.0.0.1` / `::1`）且带有合法 `X-AG-Pairing-Token` 的请求，拒绝任何经过 `X-Forwarded-For` / `CF-Connecting-IP` 转发的请求，且只允许写入 `<workspace>/.agents/plans/*.md`。

---

## CLI 参数速查

```text
node src/cli.js [options]

  -w, --workspace <dir>   目标工作区目录（默认为当前终端所在目录）
      --init              如果目标目录不存在则自动创建（适合从零开始的新项目）
      --allow-write       允许本地 Chrome 扩展新建目录和首次创建文件；修改已有文件仍需人工点击批准
  -p, --port <port>       本地 HTTP 监听端口（默认 4789）
      --host <host>       监听地址（默认 127.0.0.1）
      --token <secret>    自定义 Chrome 扩展配对用的 Pairing Token
      --no-mcp-auth       关闭 /mcp 端点的 OAuth 2.1 鉴权（仅限临时调试）
      --tunnel            自动启动 cloudflared 快速隧道暴露 /mcp
  -h, --help              显示帮助信息
```

---

## 常见问题排查（FAQ）

1. **为什么我在 `gemini.google.com` 的设置里找不到 Connected Apps 或 `/devmode` 打不开？**
   * 官方开发者模式路径是 `/devmode`（不是 `/dev`），且 Connected Apps Platform 仍在分批推送（美区/英文环境优先）。遇到这种情况请直接使用 **Mode B（Chrome 扩展）**，效果完全等价且不依赖账号灰度。
2. **扩展提示 `Cannot reach Gemini page content script` 怎么办？**
   * 安装或更新扩展后，已打开的 `gemini.google.com` 标签页需要**刷新（F5）**一次，Content Script 才会注入页面。
3. **点击“自动只读回传”后，消息填进了输入框但没有自动点发送？**
   * 如果 Gemini 网页版界面改版导致发送按钮选择器未命中，只需手动按一下 `Enter` 即可发送；也可以点击侧边栏的“检测最新回复”手动触发下一轮。
4. **如何同时对多个项目使用？**
   * 在不同端口分别启动 Bridge（例如 `-p 4789` 和 `-p 4790`），并在扩展侧边栏切换对应的 `Bridge URL` 与 `Pairing Token` 即可。

---

## 运行测试

本项目使用 Node.js 内置 `node:test` 运行完整的安全边界、工具引擎、MCP JSON-RPC、OAuth 2.1 PKCE/DCR 与本地 API 集成测试：

```powershell
npm test
```

---

## 致谢（Acknowledgements）

* 本项目的核心设计理念——**“Web 端大模型负责思考、规划与独立审查，本地 Agent 负责安全执行；通过只读边界按需读取工作区而不盲传全库”**——深受开源项目 **[XiaoDuoYa/codex-with-chatgpt](https://github.com/XiaoDuoYa/codex-with-chatgpt)** 的启发，特此向原作者及社区贡献者致以诚挚感谢！

---

## 开源许可（License）

本项目基于 **[MIT License](./LICENSE)** 开源，**允许自由使用、复制、修改、合并、发布、分发、再许可及用于商业用途**（需保留原版权与许可声明）。
