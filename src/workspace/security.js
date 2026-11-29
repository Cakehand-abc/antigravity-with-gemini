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

export function resolveWorkspaceRoot(dirPath, { createIfMissing = false } = {}) {
  if (!dirPath || typeof dirPath !== 'string') {
    throw new WorkspaceSecurityError('Workspace path must be a non-empty string.');
  }
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved)) {
    if (createIfMissing) {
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
 * Resolves a path for create-only scaffolding inside workspaceRoot.
 * Blocks traversal, symlink escapes, ignored/sensitive paths, and existing targets.
 */
export function resolveSafeCreatePath(workspaceRoot, targetPath) {
  if (typeof targetPath !== 'string' || targetPath.includes('\0') || !targetPath.trim()) {
    throw new WorkspaceSecurityError('Target path must be a non-empty string.', 'INVALID_ARGS');
  }
  const cleanInput = targetPath.trim();
  if (path.isAbsolute(cleanInput)) {
    throw new WorkspaceSecurityError('Create path must be relative to workspace.', 'OUT_OF_BOUNDS');
  }

  const candidate = path.resolve(workspaceRoot, cleanInput);
  if (!isWithinRoot(workspaceRoot, candidate)) {
    throw new WorkspaceSecurityError(
      `Access denied: "${cleanInput}" resolves outside workspace boundary.`,
      'OUT_OF_BOUNDS',
    );
  }

  const relPath = toPosixRelPath(path.relative(workspaceRoot, candidate));
  if (!relPath || relPath === '.') {
    throw new WorkspaceSecurityError('Cannot create workspace root itself.', 'INVALID_ARGS');
  }

  const segments = relPath.split('/');
  if (segments.some((seg) => seg === '.git' || seg === 'node_modules')) {
    throw new WorkspaceSecurityError(`Access denied: "${relPath}" targets a protected directory.`, 'SENSITIVE_FILE');
  }
  if (isSensitivePath(relPath)) {
    throw new WorkspaceSecurityError(
      `Access denied: "${relPath}" is blocked by sensitive file policy.`,
      'SENSITIVE_FILE',
    );
  }

  // Verify nearest existing ancestor does not escape via symlink
  let probe = path.dirname(candidate);
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  const realAncestor = fs.realpathSync(probe);
  if (!isWithinRoot(workspaceRoot, realAncestor)) {
    throw new WorkspaceSecurityError(
      `Access denied: ancestor of "${cleanInput}" escapes workspace via symlink.`,
      'OUT_OF_BOUNDS',
    );
  }

  if (fs.existsSync(candidate)) {
    throw new WorkspaceSecurityError(
      `Refused to overwrite existing path "${relPath}". Only creating new files/directories is allowed.`,
      'ALREADY_EXISTS',
    );
  }

  return {
    absPath: candidate,
    relPath,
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
