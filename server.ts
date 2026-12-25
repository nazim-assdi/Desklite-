import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import { createServer as createViteServer } from 'vite';
import { ensureSandbox } from './server/sandbox';
import { isValidScreenshotFilename, SHOTS_DIR } from './server/browser';
import { runAutonomousAgent } from './server/agent';
import type { TargetOS } from './src/utils/types';

const pendingApprovals = new Map<string, (approved: boolean) => void>();

async function startServer() {
  await ensureSandbox();

  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '1mb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Serve validated agent browser screenshots
  app.get('/api/agent/screenshot/:name', (req, res) => {
    const name = req.params.name ?? '';
    if (!isValidScreenshotFilename(name)) {
      return res.status(400).json({ error: 'Invalid screenshot name.' });
    }
    const resolved = path.resolve(SHOTS_DIR, name);
    if (!resolved.startsWith(SHOTS_DIR + path.sep) || !fs.existsSync(resolved)) {
      return res.status(404).json({ error: 'Screenshot not found.' });
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.sendFile(resolved);
  });

  // Resolve interactive Approve / Skip decision from the chat UI
  app.post('/api/agent/confirm', (req, res) => {
    const approvalId = typeof req.body?.approvalId === 'string' ? req.body.approvalId : '';
    const approved = req.body?.approved === true;
    const resolver = pendingApprovals.get(approvalId);
    if (!resolver) {
      return res.status(404).json({ error: 'Confirmation request expired or not found.' });
    }
    pendingApprovals.delete(approvalId);
    resolver(approved);
    res.json({ ok: true, approved });
  });

  // Streaming autonomous agent endpoint (NDJSON over chunked HTTP)
  app.post('/api/agent/run', async (req, res) => {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) {
      return res.status(400).json({ error: 'Please enter a message or task.' });
    }
    if (prompt.length > 4000) {
      return res.status(400).json({ error: 'Message is too long (max 4000 characters).' });
    }

    const targetOs: TargetOS =
      req.body?.targetOs === 'macos' || req.body?.targetOs === 'linux'
        ? req.body.targetOs
        : 'windows';
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    const askFirst = req.body?.askFirst !== false;

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const controller = new AbortController();
    const localIds: string[] = [];
    const abortDisconnectedRun = () => {
      if (res.writableEnded || controller.signal.aborted) return;
      controller.abort();
      for (const id of localIds) {
        const fn = pendingApprovals.get(id);
        if (fn) {
          pendingApprovals.delete(id);
          fn(false);
        }
      }
    };
    req.on('aborted', abortDisconnectedRun);
    res.on('close', abortDisconnectedRun);

    const emit = (event: unknown) => {
      if (res.writableEnded) return;
      res.write(`${JSON.stringify(event)}\n`);
    };

    const requestApproval = askFirst
      ? ({
          tool,
          label,
          detail,
        }: {
          tool: 'browser' | 'terminal' | 'files';
          label: string;
          detail: string;
        }) =>
          new Promise<boolean>((resolve) => {
            if (controller.signal.aborted) {
              resolve(false);
              return;
            }
            const approvalId = crypto.randomUUID();
            localIds.push(approvalId);
            const timer = setTimeout(() => {
              pendingApprovals.delete(approvalId);
              resolve(false);
            }, 120000);
            pendingApprovals.set(approvalId, (approved) => {
              clearTimeout(timer);
              resolve(approved);
            });
            emit({
              type: 'confirm',
              confirmation: { approvalId, tool, label, detail },
            });
          })
      : undefined;

    try {
      await runAutonomousAgent({
        prompt,
        targetOs,
        history,
        emit,
        requestApproval,
        signal: controller.signal,
      });
    } catch (err) {
      emit({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to run task.',
      });
      emit({ type: 'done' });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DeskLite server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start DeskLite server:', err);
  process.exit(1);
});
