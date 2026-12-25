import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveSafeSandboxPath, sanitizeFileName } from './paths';

const ROOT = path.resolve('/tmp/desklite-test-sandbox');

test('resolveSafeSandboxPath allows nested relative paths inside root', () => {
  const resolved = resolveSafeSandboxPath(ROOT, 'notes/today.md');
  assert.equal(resolved, path.join(ROOT, 'notes', 'today.md'));
  assert.equal(resolveSafeSandboxPath(ROOT, ''), ROOT);
});

test('resolveSafeSandboxPath rejects traversal, absolute, and sibling prefix escapes', () => {
  assert.throws(() => resolveSafeSandboxPath(ROOT, '../secret.txt'));
  assert.throws(() => resolveSafeSandboxPath(ROOT, 'notes/../../etc/passwd'));
  assert.throws(() => resolveSafeSandboxPath(ROOT, '/etc/passwd'));
  assert.throws(() => resolveSafeSandboxPath(ROOT, '../desklite-test-sandbox-evil/a.txt'));
  assert.throws(() => resolveSafeSandboxPath(ROOT, 'file\0name.txt'));
});

test('sanitizeFileName rejects separators and dots', () => {
  assert.equal(sanitizeFileName('todo.txt'), 'todo.txt');
  assert.throws(() => sanitizeFileName('../evil'));
  assert.throws(() => sanitizeFileName('dir/file.txt'));
  assert.throws(() => sanitizeFileName(''));
});
