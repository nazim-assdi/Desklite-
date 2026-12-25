import path from 'node:path';

/**
 * Resolves a user-supplied relative path strictly inside rootDir.
 * Rejects absolute paths, null bytes, traversal segments, and sibling prefix bypasses.
 */
export function resolveSafeSandboxPath(rootDir: string, relativeInput: string): string {
  const normalizedRoot = path.resolve(rootDir);
  const raw = (relativeInput ?? '').replaceAll('\\', '/').trim();

  if (raw.includes('\0')) {
    throw new Error('Invalid path: null byte not allowed.');
  }

  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) {
    throw new Error('Invalid path: absolute paths are not allowed.');
  }

  const cleaned = raw === '' || raw === '.' ? '' : raw;
  const resolved = path.resolve(normalizedRoot, cleaned);

  if (resolved !== normalizedRoot && !resolved.startsWith(normalizedRoot + path.sep)) {
    throw new Error('Invalid path: escapes the workspace sandbox.');
  }

  return resolved;
}

export function sanitizeFileName(input: string): string {
  const trimmed = (input ?? '').trim();
  if (!trimmed) {
    throw new Error('Name cannot be empty.');
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    throw new Error('Name cannot contain path separators.');
  }
  if (trimmed === '.' || trimmed === '..') {
    throw new Error('Invalid file or folder name.');
  }
  if (trimmed.length > 120) {
    throw new Error('Name is too long (max 120 characters).');
  }
  return trimmed;
}

export function toRelativePosix(rootDir: string, targetPath: string): string {
  const rel = path.relative(path.resolve(rootDir), path.resolve(targetPath));
  return rel.split(path.sep).join('/');
}
