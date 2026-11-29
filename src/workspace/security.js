import fs from 'node:fs';
import path from 'node:path';

export class WorkspaceSecurityError extends Error {
  constructor(message, code = 'SECURITY_ERROR') {
    super(message);
    this.name = 'WorkspaceSecurityError';
    this.code = code;
  }
}

const DEFAULT_IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  'dist',
  'build',
  'coverage',
  '.ag-gemini',
]);

const ALLOWED_ENV_TEMPLATES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
]);

const SENSITIVE_BASENAME_PATTERNS = [
  /^\.env($|\.)/i,
  /^\.envrc$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^\.netrc$/i,
  /^\.htpasswd$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /(^|[._-])(secret|secrets|credential|credentials|token|private[-_]?key)\.(json|ya?ml|toml|txt|ini|conf)$/i,
];

const SENSITIVE_REL_PATH_PATTERNS = [
  /(^|\/)\.git\/(config|credentials|logs\/)/i,
  /(^|\/)\.ssh\//i,
  /(^|\/)\.aws\//i,
  /(^|\/)\.gnupg\//i,
];

export function toPosixRelPath(relPath) {
  return relPath.split(path.sep).join('/');
}

export function resolveWorkspaceRoot(dirPath, { init = false } = {}) {
  if (!dirPath || typeof dirPath !== 'string') {
    throw new WorkspaceSecurityError('Workspace path must be a non-empty string.');
  }
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved)) {
    if (init) {
      fs.mkdirSync(resolved, { recursive: true });
    } else {
      throw new WorkspaceSecurityError(`Workspace directory does not exist: ${resolved}`);
    }
  }
  const real = fs.realpathSync(resolved);
  const stat = fs.statSync(real);
  if (!stat.isDirectory()) {
    throw new WorkspaceSecurityError(`Workspace path is not a directory: ${real}`);
  }
  return real;
}

export function isIgnoredDir(dirName) {
  return DEFAULT_IGNORED_DIRS.has(dirName);
}

export function isSensitivePath(relPath) {
  const posix = toPosixRelPath(relPath).replace(/^\/+/, '');
  if (!posix || posix === '.') return false;

  const base = path.posix.basename(posix);
  if (ALLOWED_ENV_TEMPLATES.has(base.toLowerCase())) {
    return false;
  }

  for (const pat of SENSITIVE_BASENAME_PATTERNS) {
    if (pat.test(base)) return true;
  }
  for (const pat of SENSITIVE_REL_PATH_PATTERNS) {
    if (pat.test(posix)) return true;
  }
  return false;
}

export function isWithinRoot(realRoot, realTarget) {
  const rel = path.relative(realRoot, realTarget);
  if (rel === '') return true;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Resolves an existing path inside workspaceRoot, blocking traversal,
 * symlink escapes, and sensitive files.
 */
export function resolveSafePath(workspaceRoot, targetPath = '.', { allowSensitive = false } = {}) {
  if (typeof targetPath !== 'string' || targetPath.includes('\0')) {
    throw new WorkspaceSecurityError('Invalid target path.');
  }
  const cleanInput = targetPath.trim() === '' ? '.' : targetPath.trim();
  const candidate = path.isAbsolute(cleanInput)
    ? path.resolve(cleanInput)
    : path.resolve(workspaceRoot, cleanInput);

  if (!fs.existsSync(candidate)) {
    throw new WorkspaceSecurityError(`Path does not exist: ${cleanInput}`, 'NOT_FOUND');
  }

  const realTarget = fs.realpathSync(candidate);
  if (!isWithinRoot(workspaceRoot, realTarget)) {
    throw new WorkspaceSecurityError(
      `Access denied: "${cleanInput}" resolves outside workspace boundary.`,
      'OUT_OF_BOUNDS',
    );
  }

  const relPath = toPosixRelPath(path.relative(workspaceRoot, realTarget)) || '.';
  if (!allowSensitive && isSensitivePath(relPath)) {
    throw new WorkspaceSecurityError(
      `Access denied: "${relPath}" is blocked by sensitive file policy.`,
      'SENSITIVE_FILE',
    );
  }

  return {
    absPath: realTarget,
    relPath,
  };
}

/**
 * Resolves a writable path inside workspaceRoot for controlled scaffold/write tools.
 * Blocks .git/, sensitive files, traversal, and symlink escapes even when target does not exist yet.
 */
export function resolveSafeWritePath(workspaceRoot, targetPath) {
  if (!targetPath || typeof targetPath !== 'string' || targetPath.includes('\0')) {
    throw new WorkspaceSecurityError('Invalid target path.', 'INVALID_ARGS');
  }
  const cleanInput = targetPath.trim();
  if (!cleanInput || cleanInput === '.') {
    throw new WorkspaceSecurityError('Target path cannot be workspace root.', 'INVALID_ARGS');
  }

  const candidate = path.isAbsolute(cleanInput)
    ? path.resolve(cleanInput)
    : path.resolve(workspaceRoot, cleanInput);

  if (!isWithinRoot(workspaceRoot, candidate)) {
    throw new WorkspaceSecurityError(
      `Access denied: "${cleanInput}" resolves outside workspace boundary.`,
      'OUT_OF_BOUNDS',
    );
  }

  // Verify nearest existing ancestor does not escape via symlink
  let probe = candidate;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.existsSync(probe)) {
    const realAncestor = fs.realpathSync(probe);
    if (!isWithinRoot(workspaceRoot, realAncestor)) {
      throw new WorkspaceSecurityError(
        `Access denied: "${cleanInput}" escapes workspace via symlink.`,
        'OUT_OF_BOUNDS',
      );
    }
  }

  const relPath = toPosixRelPath(path.relative(workspaceRoot, candidate));
  if (relPath === '.git' || relPath.startsWith('.git/')) {
    throw new WorkspaceSecurityError('Access denied: modifying .git directory is blocked.', 'SENSITIVE_FILE');
  }
  if (isSensitivePath(relPath)) {
    throw new WorkspaceSecurityError(
      `Access denied: "${relPath}" is blocked by sensitive file policy.`,
      'SENSITIVE_FILE',
    );
  }

  return {
    absPath: candidate,
    relPath,
    exists: fs.existsSync(candidate),
  };
}

/**
 * Resolves a writable path strictly inside `<workspaceRoot>/.agents/plans`
 * for the user-initiated local plan saver (never exposed via MCP).
 */
export function resolvePlanSavePath(workspaceRoot, fileName = 'gemini-plan.md') {
  if (typeof fileName !== 'string' || fileName.includes('\0')) {
    throw new WorkspaceSecurityError('Invalid plan filename.');
  }
  const baseName = path.basename(fileName.trim() || 'gemini-plan.md').replace(/[^a-zA-Z0-9._-]/g, '-');
  const finalName = baseName.endsWith('.md') ? baseName : `${baseName}.md`;
  const plansDir = path.join(workspaceRoot, '.agents', 'plans');
  fs.mkdirSync(plansDir, { recursive: true });
  const realPlansDir = fs.realpathSync(plansDir);
  if (!isWithinRoot(workspaceRoot, realPlansDir)) {
    throw new WorkspaceSecurityError('Plans directory escapes workspace boundary.');
  }
  return path.join(realPlansDir, finalName);
}
