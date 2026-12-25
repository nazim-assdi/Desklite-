import fs from 'node:fs/promises';
import path from 'node:path';
import dns from 'node:dns/promises';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { validateSafeWebUrl } from '../src/utils/urlSafety';

const execFileAsync = promisify(execFile);

export const SHOTS_DIR = path.resolve(process.cwd(), '.agent-shots');
const MAX_STORED_SHOTS = 20;
const SESSION_NAME = 'desklite-agent';

function isPrivateIp(ip: string): boolean {
  if (!ip) return true;
  const clean = ip.toLowerCase();
  if (clean === '::1' || clean === '::' || clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) {
    return true;
  }
  const v4 = clean.startsWith('::ffff:') ? clean.slice(7) : clean;
  const parts = v4.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

async function assertPublicHost(urlStr: string): Promise<string> {
  const checked = validateSafeWebUrl(urlStr);
  if (!checked.valid) {
    throw new Error(checked.error);
  }
  const parsed = new URL(checked.url);
  const host = parsed.hostname;
  try {
    const records = await dns.lookup(host, { all: true });
    if (records.length === 0) {
      throw new Error(`Could not resolve host "${host}".`);
    }
    for (const rec of records) {
      if (isPrivateIp(rec.address)) {
        throw new Error('Blocked private or local network address.');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('Blocked private')) {
      throw err;
    }
    throw new Error(`Host "${host}" could not be reached safely.`);
  }
  return checked.url;
}

async function pruneOldScreenshots(): Promise<void> {
  try {
    const files = await fs.readdir(SHOTS_DIR);
    const pngs = files.filter((f) => /^[a-f0-9-]+\.png$/i.test(f));
    if (pngs.length <= MAX_STORED_SHOTS) return;
    const stats = await Promise.all(
      pngs.map(async (name) => {
        const s = await fs.stat(path.join(SHOTS_DIR, name));
        return { name, mtimeMs: s.mtimeMs };
      }),
    );
    stats.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const toDelete = stats.slice(0, stats.length - MAX_STORED_SHOTS);
    await Promise.all(
      toDelete.map((f) => fs.rm(path.join(SHOTS_DIR, f.name), { force: true })),
    );
  } catch {
    // non-fatal cleanup
  }
}

export interface BrowserActionResult {
  url: string;
  title: string;
  snippet: string;
  screenshotUrl?: string;
}

/**
 * Opens a validated public URL in headless Chromium via the container's
 * pre-installed playwright-cli binary (shell: false), captures a screenshot
 * and a concise accessibility text snapshot, then closes the session.
 */
export async function browseWebpageLive(rawUrl: string): Promise<BrowserActionResult> {
  const safeUrl = await assertPublicHost(rawUrl);
  await fs.mkdir(SHOTS_DIR, { recursive: true });

  const shotName = `${crypto.randomUUID()}.png`;
  const shotPath = path.join(SHOTS_DIR, shotName);
  const relShotPath = path.relative(process.cwd(), shotPath);

  const sessionFlag = `-s=${SESSION_NAME}-${crypto.randomBytes(3).toString('hex')}`;

  try {
    await execFileAsync(
      'playwright-cli',
      [sessionFlag, 'open', '--browser=chromium', safeUrl],
      { shell: false, timeout: 18000, maxBuffer: 2 * 1024 * 1024 },
    );

    await execFileAsync(
      'playwright-cli',
      [sessionFlag, 'resize', '1280', '720'],
      { shell: false, timeout: 8000 },
    );

    const titleRes = await execFileAsync(
      'playwright-cli',
      [sessionFlag, 'eval', 'document.title'],
      { shell: false, timeout: 8000 },
    ).catch(() => ({ stdout: '' }));

    const textRes = await execFileAsync(
      'playwright-cli',
      [sessionFlag, 'eval', '(document.body?.innerText || "").slice(0, 3000)'],
      { shell: false, timeout: 8000, maxBuffer: 2 * 1024 * 1024 },
    ).catch(() => ({ stdout: '' }));

    await execFileAsync(
      'playwright-cli',
      [sessionFlag, 'screenshot', `--filename=${relShotPath}`],
      { shell: false, timeout: 15000 },
    );

    const exists = await fs
      .access(shotPath)
      .then(() => true)
      .catch(() => false);

    void pruneOldScreenshots();

    const cleanEval = (raw: string) => {
      const m = /### Result\s*([\s\S]*?)(?:\n### |$)/.exec(raw);
      return (m ? m[1] : raw).trim().replace(/^"|"$/g, '');
    };

    return {
      url: safeUrl,
      title: cleanEval(titleRes.stdout) || safeUrl,
      snippet: cleanEval(textRes.stdout).slice(0, 2200),
      screenshotUrl: exists ? `/api/agent/screenshot/${shotName}` : undefined,
    };
  } finally {
    await execFileAsync('playwright-cli', [sessionFlag, 'close'], {
      shell: false,
      timeout: 5000,
    }).catch(() => {
      // ignore close errors
    });
  }
}

export function isValidScreenshotFilename(name: string): boolean {
  return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.png$/i.test(name);
}
