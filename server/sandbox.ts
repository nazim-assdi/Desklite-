import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  evaluateMathExpression,
  parseSandboxCommand,
  SANDBOX_COMMANDS,
} from '../src/utils/commandSafety';
import {
  resolveSafeSandboxPath,
  sanitizeFileName,
  toRelativePosix,
} from './paths';
import { formatBytes, formatUptime } from '../src/utils/utilities';
import type { FileEntry, SystemSnapshot } from '../src/utils/types';

const execFileAsync = promisify(execFile);

export const SANDBOX_ROOT = path.resolve(process.cwd(), 'workspace-sandbox');
const MAX_FILE_BYTES = 512 * 1024; // 512 KB per text file in lite mode

let initPromise: Promise<void> | null = null;

export async function ensureSandbox(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      await fs.mkdir(SANDBOX_ROOT, { recursive: true });
      const entries = await fs.readdir(SANDBOX_ROOT);
      if (entries.length === 0) {
        await fs.writeFile(
          path.join(SANDBOX_ROOT, 'welcome.md'),
          [
            '# Welcome to DeskLite',
            '',
            'This is your lightweight workspace sandbox.',
            'Files created here can be inspected from the Files view or the Terminal.',
            '',
            '## Quick ideas to try',
            '- Run `ls`, `sysinfo`, `df`, or `calc (150 * 1.15)` in the Terminal.',
            '- Ask the Assistant in English, Bangla, or Banglish for any PC task.',
            '- Use the Browser view to search the web and summarize URLs with live sources.',
            '- Open Tools for instant JSON formatting, password generation, and unit conversion.',
          ].join('\n'),
          'utf8',
        );
        await fs.writeFile(
          path.join(SANDBOX_ROOT, 'notes.txt'),
          [
            'Daily Checklist',
            '---------------',
            '[ ] Review system disk usage',
            '[ ] Summarize bookmarked documentation',
            '[ ] Save custom quick commands in Tools',
          ].join('\n'),
          'utf8',
        );
        await fs.writeFile(
          path.join(SANDBOX_ROOT, 'sample.json'),
          JSON.stringify(
            {
              workspace: 'DeskLite',
              mode: 'lite',
              features: ['assistant', 'browser', 'terminal', 'files', 'tools'],
              createdAt: new Date().toISOString().slice(0, 10),
            },
            null,
            2,
          ),
          'utf8',
        );
      }
    })();
  }
  return initPromise;
}

export function getSystemSnapshot(): SystemSnapshot {
  return {
    platform: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    nodeVersion: process.version,
    hostname: 'desklite-sandbox',
    cpuCount: os.cpus().length,
    totalMemoryMB: Math.round(os.totalmem() / (1024 * 1024)),
    freeMemoryMB: Math.round(os.freemem() / (1024 * 1024)),
    uptimeSeconds: Math.floor(os.uptime()),
    sandboxDirName: 'workspace-sandbox',
  };
}

export async function listSandboxEntries(subPath = ''): Promise<FileEntry[]> {
  await ensureSandbox();
  const dirPath = resolveSafeSandboxPath(SANDBOX_ROOT, subPath);
  const stat = await fs.stat(dirPath);
  if (!stat.isDirectory()) {
    throw new Error('Target path is not a folder.');
  }

  const dirents = await fs.readdir(dirPath, { withFileTypes: true });
  const results: FileEntry[] = [];

  for (const d of dirents) {
    if (d.name.startsWith('.')) continue;
    const fullPath = path.join(dirPath, d.name);
    try {
      const s = await fs.lstat(fullPath);
      if (s.isSymbolicLink()) continue;
      results.push({
        name: d.name,
        path: toRelativePosix(SANDBOX_ROOT, fullPath),
        type: s.isDirectory() ? 'directory' : 'file',
        size: s.isDirectory() ? 0 : s.size,
        updatedAt: s.mtime.toISOString(),
      });
    } catch {
      // Skip unreadable entry
    }
  }

  results.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return results;
}

export async function readSandboxFile(relPath: string): Promise<{ path: string; name: string; content: string; size: number; updatedAt: string }> {
  await ensureSandbox();
  const fullPath = resolveSafeSandboxPath(SANDBOX_ROOT, relPath);
  const stat = await fs.lstat(fullPath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error('Requested item is not a regular file.');
  }
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error(`File exceeds the lite editor limit of ${formatBytes(MAX_FILE_BYTES)}.`);
  }
  const content = await fs.readFile(fullPath, 'utf8');
  return {
    path: toRelativePosix(SANDBOX_ROOT, fullPath),
    name: path.basename(fullPath),
    content,
    size: stat.size,
    updatedAt: stat.mtime.toISOString(),
  };
}

export async function writeSandboxFile(relPath: string, content: string): Promise<FileEntry> {
  await ensureSandbox();
  if (typeof content !== 'string') {
    throw new Error('File content must be text.');
  }
  const byteLen = Buffer.byteLength(content, 'utf8');
  if (byteLen > MAX_FILE_BYTES) {
    throw new Error(`Content exceeds the lite editor limit of ${formatBytes(MAX_FILE_BYTES)}.`);
  }
  const fullPath = resolveSafeSandboxPath(SANDBOX_ROOT, relPath);
  if (fullPath === SANDBOX_ROOT) {
    throw new Error('Provide a file name inside the workspace.');
  }
  const baseName = path.basename(fullPath);
  sanitizeFileName(baseName);

  const parentDir = path.dirname(fullPath);
  resolveSafeSandboxPath(SANDBOX_ROOT, toRelativePosix(SANDBOX_ROOT, parentDir));
  await fs.mkdir(parentDir, { recursive: true });
  await fs.writeFile(fullPath, content, 'utf8');
  const stat = await fs.stat(fullPath);

  return {
    name: baseName,
    path: toRelativePosix(SANDBOX_ROOT, fullPath),
    type: 'file',
    size: stat.size,
    updatedAt: stat.mtime.toISOString(),
  };
}

export async function createSandboxFolder(parentRelPath: string, folderName: string): Promise<FileEntry> {
  await ensureSandbox();
  const safeName = sanitizeFileName(folderName);
  const rel = parentRelPath ? `${parentRelPath}/${safeName}` : safeName;
  const fullPath = resolveSafeSandboxPath(SANDBOX_ROOT, rel);
  await fs.mkdir(fullPath, { recursive: true });
  const stat = await fs.stat(fullPath);
  return {
    name: safeName,
    path: toRelativePosix(SANDBOX_ROOT, fullPath),
    type: 'directory',
    size: 0,
    updatedAt: stat.mtime.toISOString(),
  };
}

export async function renameSandboxEntry(relPath: string, newName: string): Promise<FileEntry> {
  await ensureSandbox();
  const fullPath = resolveSafeSandboxPath(SANDBOX_ROOT, relPath);
  if (fullPath === SANDBOX_ROOT) {
    throw new Error('Cannot rename workspace root.');
  }
  const safeNewName = sanitizeFileName(newName);
  const targetPath = path.join(path.dirname(fullPath), safeNewName);
  resolveSafeSandboxPath(SANDBOX_ROOT, toRelativePosix(SANDBOX_ROOT, targetPath));
  try {
    await fs.access(targetPath);
    throw new Error(`"${safeNewName}" already exists.`);
  } catch (err) {
    if (err instanceof Error && err.message.includes('already exists')) throw err;
  }
  await fs.rename(fullPath, targetPath);
  const stat = await fs.stat(targetPath);
  return {
    name: safeNewName,
    path: toRelativePosix(SANDBOX_ROOT, targetPath),
    type: stat.isDirectory() ? 'directory' : 'file',
    size: stat.isDirectory() ? 0 : stat.size,
    updatedAt: stat.mtime.toISOString(),
  };
}

export async function deleteSandboxEntry(relPath: string): Promise<void> {
  await ensureSandbox();
  const fullPath = resolveSafeSandboxPath(SANDBOX_ROOT, relPath);
  if (fullPath === SANDBOX_ROOT) {
    throw new Error('Cannot delete workspace root.');
  }
  await fs.rm(fullPath, { recursive: true, force: false });
}

async function collectFilesRecursive(dir: string, out: string[] = [], depth = 0): Promise<string[]> {
  if (depth > 4) return out;
  const dirents = await fs.readdir(dir, { withFileTypes: true });
  for (const d of dirents) {
    if (d.name.startsWith('.')) continue;
    const full = path.join(dir, d.name);
    const s = await fs.lstat(full);
    if (s.isSymbolicLink()) continue;
    out.push(toRelativePosix(SANDBOX_ROOT, full) + (s.isDirectory() ? '/' : ''));
    if (s.isDirectory()) {
      await collectFilesRecursive(full, out, depth + 1);
    }
  }
  return out;
}

export interface CommandExecutionResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
}

export async function runSandboxCommand(rawCommand: string): Promise<CommandExecutionResult> {
  await ensureSandbox();
  const started = Date.now();
  const parsedResult = parseSandboxCommand(rawCommand);
  if (!parsedResult.ok) {
    return { stdout: '', stderr: parsedResult.error, exitCode: 1, durationMs: Date.now() - started };
  }

  const { name, args } = parsedResult.parsed;

  try {
    let stdout = '';
    switch (name) {
      case 'clear': {
        stdout = '__CLEAR__';
        break;
      }
      case 'help': {
        const lines = ['Built-in sandbox commands:', ''];
        for (const cmd of SANDBOX_COMMANDS) {
          lines.push(`  ${cmd.usage.padEnd(20)} ${cmd.description}`);
        }
        lines.push('', 'Tip: Switch to "OS Builder" for copyable Windows, macOS, and Linux commands.');
        stdout = lines.join('\n');
        break;
      }
      case 'pwd': {
        stdout = '/workspace-sandbox';
        break;
      }
      case 'ls': {
        const entries = await listSandboxEntries(args[0] ?? '');
        if (entries.length === 0) {
          stdout = '(empty folder)';
        } else {
          stdout = entries
            .map((e) => {
              const kind = e.type === 'directory' ? 'DIR ' : 'FILE';
              const size = e.type === 'directory' ? '-' : formatBytes(e.size);
              return `${kind}  ${size.padStart(8)}  ${e.name}${e.type === 'directory' ? '/' : ''}`;
            })
            .join('\n');
        }
        break;
      }
      case 'cat': {
        if (!args[0]) throw new Error('Usage: cat <file>');
        const file = await readSandboxFile(args[0]);
        stdout = file.content;
        break;
      }
      case 'head': {
        if (!args[0]) throw new Error('Usage: head <file> [lines]');
        const count = args[1] ? Math.max(1, Math.min(200, Number.parseInt(args[1], 10) || 10)) : 10;
        const file = await readSandboxFile(args[0]);
        stdout = file.content.split(/\r?\n/).slice(0, count).join('\n');
        break;
      }
      case 'wc': {
        if (!args[0]) throw new Error('Usage: wc <file>');
        const file = await readSandboxFile(args[0]);
        const lines = file.content === '' ? 0 : file.content.split(/\r?\n/).length;
        const words = file.content.trim() ? file.content.trim().split(/\s+/).length : 0;
        stdout = `${lines} lines · ${words} words · ${file.size} bytes  ${file.path}`;
        break;
      }
      case 'touch': {
        if (!args[0]) throw new Error('Usage: touch <file>');
        const full = resolveSafeSandboxPath(SANDBOX_ROOT, args[0]);
        const exists = await fs
          .access(full)
          .then(() => true)
          .catch(() => false);
        if (!exists) {
          await writeSandboxFile(args[0], '');
          stdout = `Created ${args[0]}`;
        } else {
          const now = new Date();
          await fs.utimes(full, now, now);
          stdout = `Updated timestamp for ${args[0]}`;
        }
        break;
      }
      case 'mkdir': {
        if (!args[0]) throw new Error('Usage: mkdir <dir>');
        const parts = args[0].replaceAll('\\', '/').split('/').filter(Boolean);
        let current = '';
        for (const p of parts) {
          const created = await createSandboxFolder(current, p);
          current = created.path;
        }
        stdout = `Created folder ${current}/`;
        break;
      }
      case 'echo': {
        stdout = args.join(' ');
        break;
      }
      case 'date': {
        stdout = new Date().toString();
        break;
      }
      case 'whoami': {
        stdout = 'desklite-user';
        break;
      }
      case 'uname': {
        stdout = `${os.type()} ${os.release()} ${os.arch()}`;
        break;
      }
      case 'uptime': {
        const loads = os.loadavg().map((n) => n.toFixed(2)).join(', ');
        stdout = `up ${formatUptime(os.uptime())} · load average: ${loads}`;
        break;
      }
      case 'df': {
        try {
          const { stdout: dfOut } = await execFileAsync('df', ['-h', SANDBOX_ROOT], {
            shell: false,
            timeout: 3000,
          });
          stdout = dfOut.trim();
        } catch {
          stdout = 'Disk space summary is unavailable on this platform.';
        }
        break;
      }
      case 'sysinfo': {
        const snap = getSystemSnapshot();
        const usedMB = snap.totalMemoryMB - snap.freeMemoryMB;
        stdout = [
          `Platform     : ${snap.platform} (${snap.arch})`,
          `Runtime      : Node ${snap.nodeVersion}`,
          `CPUs         : ${snap.cpuCount} cores`,
          `Memory       : ${usedMB} MB used / ${snap.totalMemoryMB} MB total (${snap.freeMemoryMB} MB free)`,
          `Uptime       : ${formatUptime(snap.uptimeSeconds)}`,
          `Workspace    : /${snap.sandboxDirName}`,
        ].join('\n');
        break;
      }
      case 'node': {
        stdout = process.version;
        break;
      }
      case 'calc': {
        const expr = args.join(' ');
        const value = evaluateMathExpression(expr);
        stdout = `${expr} = ${value}`;
        break;
      }
      case 'find': {
        const needle = (args[0] ?? '').toLowerCase();
        const all = await collectFilesRecursive(SANDBOX_ROOT);
        const matched = needle ? all.filter((f) => f.toLowerCase().includes(needle)) : all;
        stdout = matched.length > 0 ? matched.join('\n') : `No files matched "${needle}".`;
        break;
      }
      default:
        throw new Error(`Command "${name}" is not implemented.`);
    }

    return {
      stdout,
      stderr: '',
      exitCode: 0,
      durationMs: Date.now() - started,
    };
  } catch (err) {
    return {
      stdout: '',
      stderr: err instanceof Error ? err.message : 'Command failed.',
      exitCode: 1,
      durationMs: Date.now() - started,
    };
  }
}
