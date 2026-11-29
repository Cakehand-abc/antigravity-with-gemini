import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  isIgnoredDir,
  isSensitivePath,
  resolveSafePath,
  resolveSafeWritePath,
  toPosixRelPath,
  WorkspaceSecurityError,
} from './security.js';

const execFileAsync = promisify(execFile);

const MAX_READ_LINES = 400;
const DEFAULT_READ_LINES = 200;
const MAX_READ_BYTES = 32 * 1024;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;

export const TOOL_DEFINITIONS = [
  {
    name: 'workspace_info',
    description:
      'Get summary information about the connected local workspace (project name, git branch, dirty file count, and read-only policy).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      title: 'Workspace Info',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'list_tree',
    description:
      'List files and directories inside the workspace up to a bounded depth and entry count. Automatically skips .git, node_modules, build outputs, and sensitive files.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative subdirectory path inside the workspace (defaults to ".").',
        },
        maxDepth: {
          type: 'integer',
          minimum: 1,
          maximum: 8,
          description: 'Maximum directory traversal depth (default: 3, max: 8).',
        },
        maxEntries: {
          type: 'integer',
          minimum: 1,
          maximum: 500,
          description: 'Maximum entries returned (default: 200, max: 500).',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      title: 'List Directory Tree',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'read_file',
    description:
      'Read a bounded line range from a text file in the workspace with 1-based line numbers. Sensitive files (.env, keys, credentials) are blocked.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative file path inside the workspace.',
        },
        startLine: {
          type: 'integer',
          minimum: 1,
          description: '1-based start line (default: 1).',
        },
        endLine: {
          type: 'integer',
          minimum: 1,
          description: '1-based inclusive end line (default: startLine + 199, max 400 lines per call).',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    annotations: {
      title: 'Read File Range',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'search_code',
    description:
      'Search for a literal string or regular expression across text files in the workspace. Returns matching file paths, line numbers, and line previews.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search text or regex pattern.',
        },
        path: {
          type: 'string',
          description: 'Relative subdirectory or file to scope search (default: ".").',
        },
        regex: {
          type: 'boolean',
          description: 'Treat query as a regular expression (default: false).',
        },
        caseSensitive: {
          type: 'boolean',
          description: 'Match case-sensitively (default: false).',
        },
        maxResults: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Maximum matching lines to return (default: 40, max: 100).',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: {
      title: 'Search Code',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'git_status',
    description: 'Run read-only `git status --short --branch` in the workspace.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      title: 'Git Status',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'git_diff',
    description:
      'Inspect read-only git diff for unstaged or staged changes, optionally scoped to a path or summary stats.',
    inputSchema: {
      type: 'object',
      properties: {
        staged: {
          type: 'boolean',
          description: 'Show staged changes (--cached) instead of working tree diff (default: false).',
        },
        path: {
          type: 'string',
          description: 'Optional relative path inside the workspace.',
        },
        statOnly: {
          type: 'boolean',
          description: 'Return only `git diff --stat` summary (default: false).',
        },
        maxBytes: {
          type: 'integer',
          minimum: 500,
          maximum: 48000,
          description: 'Maximum diff bytes returned (default: 24000).',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      title: 'Git Diff',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'git_log',
    description: 'Show recent read-only git commits (`git log --oneline`).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Number of commits to return (default: 15, max: 50).',
        },
        path: {
          type: 'string',
          description: 'Optional relative path to filter commit history.',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      title: 'Git Log',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

export const WRITE_TOOL_DEFINITIONS = [
  {
    name: 'create_dir',
    description:
      'Create a new directory (and parent directories) inside the workspace. Safe for project scaffolding.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative directory path inside the workspace.',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    annotations: {
      title: 'Create Directory',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'write_file',
    description:
      'Write content to a file inside the workspace. Creating a brand-new file runs directly; overwriting an existing file requires explicit user approval.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative file path inside the workspace.',
        },
        content: {
          type: 'string',
          description: 'Full UTF-8 text content to write.',
        },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
    annotations: {
      title: 'Write File',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
];

function clampInt(value, fallback, min, max) {
  if (value === undefined || value === null) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

function isBinaryBuffer(buf) {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

async function runGit(workspaceRoot, args) {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd: workspaceRoot,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
      timeout: 15000,
    });
    return { ok: true, stdout: stdout ?? '', stderr: stderr ?? '' };
  } catch (err) {
    const message = err?.stderr?.trim() || err?.message || 'Git command failed.';
    return { ok: false, stdout: err?.stdout ?? '', stderr: message };
  }
}

function sanitizeGitStatusLines(stdout) {
  return stdout
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => {
      if (line.startsWith('## ')) return line;
      const filePart = line.slice(3).trim();
      if (isSensitivePath(filePart)) {
        return `${line.slice(0, 3)}[REDACTED_SENSITIVE_FILE]`;
      }
      return line;
    });
}

function stripSensitiveDiffSections(diffText) {
  if (!diffText) return '';
  const sections = diffText.split(/(?=^diff --git )/m);
  const kept = [];
  for (const section of sections) {
    const headerMatch = section.match(/^diff --git a\/(.+?) b\/(.+?)$/m);
    if (headerMatch) {
      const aPath = headerMatch[1];
      const bPath = headerMatch[2];
      if (isSensitivePath(aPath) || isSensitivePath(bPath)) {
        kept.push(`diff --git a/[REDACTED] b/[REDACTED]\n[Sensitive file diff omitted by security policy]\n`);
        continue;
      }
    }
    kept.push(section);
  }
  return kept.join('');
}

export function createWorkspaceToolkit(workspaceRoot, { allowWrite = false } = {}) {
  const activeDefinitions = allowWrite
    ? [...TOOL_DEFINITIONS, ...WRITE_TOOL_DEFINITIONS]
    : TOOL_DEFINITIONS;

  async function workspaceInfo() {
    const projectName = path.basename(workspaceRoot);
    const branchRes = await runGit(workspaceRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const statusRes = await runGit(workspaceRoot, ['status', '--short']);
    const isGitRepo = branchRes.ok;
    const dirtyLines = statusRes.ok
      ? statusRes.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0)
      : [];

    return {
      projectName,
      workspaceRootName: projectName,
      isGitRepo,
      gitBranch: isGitRepo ? branchRes.stdout.trim() : null,
      dirtyFilesCount: dirtyLines.length,
      mode: allowWrite ? 'read+scaffold-write' : 'read-only',
      allowWrite,
      tools: activeDefinitions.map((t) => t.name),
    };
  }

  async function listTree(args = {}) {
    const maxDepth = clampInt(args.maxDepth, 3, 1, 8);
    const maxEntries = clampInt(args.maxEntries, 200, 1, 500);
    const { absPath, relPath } = resolveSafePath(workspaceRoot, args.path ?? '.');
    const stat = fs.statSync(absPath);
    if (!stat.isDirectory()) {
      return {
        root: relPath,
        entries: [{ path: relPath, type: 'file', size: stat.size }],
        truncated: false,
      };
    }

    const entries = [];
    let truncated = false;
    const queue = [{ abs: absPath, rel: relPath === '.' ? '' : relPath, depth: 0 }];

    while (queue.length > 0) {
      const current = queue.shift();
      if (current.depth >= maxDepth) continue;

      let dirItems;
      try {
        dirItems = fs.readdirSync(current.abs, { withFileTypes: true });
      } catch {
        continue;
      }

      dirItems.sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

      for (const item of dirItems) {
        if (entries.length >= maxEntries) {
          truncated = true;
          break;
        }
        if (item.isSymbolicLink()) continue;
        if (item.isDirectory() && isIgnoredDir(item.name)) continue;

        const childRel = current.rel ? `${current.rel}/${item.name}` : item.name;
        if (isSensitivePath(childRel)) continue;

        const childAbs = path.join(current.abs, item.name);
        if (item.isDirectory()) {
          entries.push({ path: `${childRel}/`, type: 'dir' });
          if (current.depth + 1 < maxDepth) {
            queue.push({ abs: childAbs, rel: childRel, depth: current.depth + 1 });
          }
        } else if (item.isFile()) {
          let size = 0;
          try {
            size = fs.statSync(childAbs).size;
          } catch {
            // ignore stat failures
          }
          entries.push({ path: childRel, type: 'file', size });
        }
      }
      if (truncated) break;
    }

    return {
      root: relPath,
      maxDepth,
      count: entries.length,
      truncated,
      entries,
    };
  }

  async function readFile(args = {}) {
    if (!args.path || typeof args.path !== 'string') {
      throw new WorkspaceSecurityError('`path` is required.', 'INVALID_ARGS');
    }
    const { absPath, relPath } = resolveSafePath(workspaceRoot, args.path);
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      throw new WorkspaceSecurityError(`Target is not a file: ${relPath}`, 'NOT_FILE');
    }

    const buf = fs.readFileSync(absPath);
    if (isBinaryBuffer(buf)) {
      return {
        path: relPath,
        binary: true,
        size: stat.size,
        content: `[Binary file omitted: ${stat.size} bytes]`,
      };
    }

    const text = buf.toString('utf8');
    const lines = text.split(/\r?\n/);
    const totalLines = lines.length;
    const startLine = clampInt(args.startLine, 1, 1, Math.max(1, totalLines));
    const requestedEnd = args.endLine === undefined
      ? startLine + DEFAULT_READ_LINES - 1
      : clampInt(args.endLine, startLine + DEFAULT_READ_LINES - 1, startLine, startLine + MAX_READ_LINES - 1);
    const endLine = Math.min(totalLines, requestedEnd, startLine + MAX_READ_LINES - 1);

    const outputLines = [];
    let bytes = 0;
    let byteTruncated = false;
    let actualEndLine = startLine - 1;

    for (let lineNum = startLine; lineNum <= endLine; lineNum++) {
      const formatted = `${lineNum}: ${lines[lineNum - 1]}`;
      const nextBytes = Buffer.byteLength(formatted, 'utf8') + 1;
      if (bytes + nextBytes > MAX_READ_BYTES && outputLines.length > 0) {
        byteTruncated = true;
        break;
      }
      outputLines.push(formatted);
      bytes += nextBytes;
      actualEndLine = lineNum;
    }

    return {
      path: relPath,
      totalLines,
      startLine,
      endLine: actualEndLine,
      truncated: actualEndLine < totalLines || byteTruncated,
      content: outputLines.join('\n'),
    };
  }

  async function searchCode(args = {}) {
    if (!args.query || typeof args.query !== 'string') {
      throw new WorkspaceSecurityError('`query` is required.', 'INVALID_ARGS');
    }
    const { absPath, relPath } = resolveSafePath(workspaceRoot, args.path ?? '.');
    const maxResults = clampInt(args.maxResults, 40, 1, 100);
    const useRegex = Boolean(args.regex);
    const caseSensitive = Boolean(args.caseSensitive);

    let matcher;
    if (useRegex) {
      try {
        matcher = new RegExp(args.query, caseSensitive ? '' : 'i');
      } catch (err) {
        throw new WorkspaceSecurityError(`Invalid regex: ${err.message}`, 'INVALID_ARGS');
      }
    } else {
      const needle = caseSensitive ? args.query : args.query.toLowerCase();
      matcher = {
        test(line) {
          return (caseSensitive ? line : line.toLowerCase()).includes(needle);
        },
      };
    }

    const matches = [];
    let truncated = false;

    function scanFile(fileAbs, fileRel) {
      if (truncated || isSensitivePath(fileRel)) return;
      let stat;
      try {
        stat = fs.statSync(fileAbs);
      } catch {
        return;
      }
      if (!stat.isFile() || stat.size > MAX_SEARCH_FILE_BYTES) return;
      let buf;
      try {
        buf = fs.readFileSync(fileAbs);
      } catch {
        return;
      }
      if (isBinaryBuffer(buf)) return;
      const lines = buf.toString('utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (matcher.test(lines[i])) {
          matches.push({
            path: fileRel,
            line: i + 1,
            preview: lines[i].slice(0, 240),
          });
          if (matches.length >= maxResults) {
            truncated = true;
            return;
          }
        }
      }
    }

    function walk(dirAbs, dirRel) {
      if (truncated) return;
      let items;
      try {
        items = fs.readdirSync(dirAbs, { withFileTypes: true });
      } catch {
        return;
      }
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        if (truncated) return;
        if (item.isSymbolicLink()) continue;
        if (item.isDirectory() && isIgnoredDir(item.name)) continue;
        const childRel = dirRel ? `${dirRel}/${item.name}` : item.name;
        if (isSensitivePath(childRel)) continue;
        const childAbs = path.join(dirAbs, item.name);
        if (item.isDirectory()) {
          walk(childAbs, childRel);
        } else if (item.isFile()) {
          scanFile(childAbs, childRel);
        }
      }
    }

    const targetStat = fs.statSync(absPath);
    if (targetStat.isFile()) {
      scanFile(absPath, relPath);
    } else {
      walk(absPath, relPath === '.' ? '' : relPath);
    }

    return {
      query: args.query,
      scope: relPath,
      count: matches.length,
      truncated,
      matches,
    };
  }

  async function gitStatus() {
    const res = await runGit(workspaceRoot, ['status', '--short', '--branch']);
    if (!res.ok) {
      return { isGitRepo: false, error: res.stderr };
    }
    const lines = sanitizeGitStatusLines(res.stdout);
    return {
      isGitRepo: true,
      lines,
      output: lines.join('\n'),
    };
  }

  async function gitDiff(args = {}) {
    const staged = Boolean(args.staged);
    const statOnly = Boolean(args.statOnly);
    const maxBytes = clampInt(args.maxBytes, 24000, 500, 48000);

    const gitArgs = ['diff'];
    if (staged) gitArgs.push('--cached');
    if (statOnly) gitArgs.push('--stat');

    if (args.path) {
      const { relPath } = resolveSafePath(workspaceRoot, args.path);
      if (relPath !== '.') {
        gitArgs.push('--', relPath);
      }
    }

    const res = await runGit(workspaceRoot, gitArgs);
    if (!res.ok) {
      return { isGitRepo: false, error: res.stderr };
    }

    const cleaned = statOnly ? res.stdout : stripSensitiveDiffSections(res.stdout);
    const buf = Buffer.from(cleaned, 'utf8');
    const truncated = buf.length > maxBytes;
    const output = truncated ? buf.subarray(0, maxBytes).toString('utf8') + '\n...[diff truncated]' : cleaned;

    return {
      staged,
      statOnly,
      truncated,
      output: output || '(no differences)',
    };
  }

  async function gitLog(args = {}) {
    const limit = clampInt(args.limit, 15, 1, 50);
    const gitArgs = ['log', '--oneline', '--no-decorate', '-n', String(limit)];
    if (args.path) {
      const { relPath } = resolveSafePath(workspaceRoot, args.path);
      if (relPath !== '.') {
        gitArgs.push('--', relPath);
      }
    }
    const res = await runGit(workspaceRoot, gitArgs);
    if (!res.ok) {
      return { isGitRepo: false, error: res.stderr };
    }
    return {
      limit,
      output: res.stdout.trim() || '(no commits yet)',
    };
  }

  async function createDir(args = {}) {
    if (!allowWrite) {
      throw new WorkspaceSecurityError('Write tools are disabled (start bridge with --allow-write).', 'WRITE_DISABLED');
    }
    const { absPath, relPath } = resolveSafeWritePath(workspaceRoot, args.path);
    fs.mkdirSync(absPath, { recursive: true });
    return {
      created: true,
      path: relPath,
    };
  }

  async function writeFile(args = {}, { approved = false } = {}) {
    if (!allowWrite) {
      throw new WorkspaceSecurityError('Write tools are disabled (start bridge with --allow-write).', 'WRITE_DISABLED');
    }
    if (typeof args.content !== 'string') {
      throw new WorkspaceSecurityError('`content` string is required.', 'INVALID_ARGS');
    }
    const { absPath, relPath, exists } = resolveSafeWritePath(workspaceRoot, args.path);
    if (exists) {
      const stat = fs.statSync(absPath);
      if (stat.isDirectory()) {
        throw new WorkspaceSecurityError(`Target path is a directory: ${relPath}`, 'INVALID_ARGS');
      }
      if (!approved) {
        throw new WorkspaceSecurityError(
          `File "${relPath}" already exists. Modifying an existing file requires explicit user approval.`,
          'APPROVAL_REQUIRED',
        );
      }
    }

    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, args.content, 'utf8');
    return {
      written: true,
      action: exists ? 'modified' : 'created',
      path: relPath,
      bytes: Buffer.byteLength(args.content, 'utf8'),
    };
  }

  async function executeTool(name, args = {}, context = {}) {
    switch (name) {
      case 'workspace_info':
        return workspaceInfo();
      case 'list_tree':
        return listTree(args);
      case 'read_file':
        return readFile(args);
      case 'search_code':
        return searchCode(args);
      case 'git_status':
        return gitStatus();
      case 'git_diff':
        return gitDiff(args);
      case 'git_log':
        return gitLog(args);
      case 'create_dir':
        return createDir(args);
      case 'write_file':
        return writeFile(args, context);
      default:
        throw new WorkspaceSecurityError(`Unknown tool: ${name}`, 'UNKNOWN_TOOL');
    }
  }

  return {
    workspaceRoot,
    allowWrite,
    readOnlyDefinitions: TOOL_DEFINITIONS,
    definitions: activeDefinitions,
    executeTool,
  };
}

export { toPosixRelPath };
