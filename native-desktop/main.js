import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDesktopAgent } from './agent.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let mainWindow = null;
let currentAbort = null;
const pendingApprovals = new Map();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 920,
    height: 700,
    minWidth: 420,
    minHeight: 520,
    title: 'DeskLite Desktop',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer.html'));
}

ipcMain.handle('agent:run', async (_event, payload) => {
  if (currentAbort) currentAbort.abort();
  currentAbort = new AbortController();

  const emit = (data) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('agent:event', data);
    }
  };

  const requestApproval = ({ approvalId, tool, label, detail }) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingApprovals.delete(approvalId);
        resolve(false);
      }, 120000);
      pendingApprovals.set(approvalId, (approved) => {
        clearTimeout(timer);
        pendingApprovals.delete(approvalId);
        resolve(Boolean(approved));
      });
      emit({ type: 'confirm', approvalId, tool, label, detail });
    });

  void runDesktopAgent({
    prompt: String(payload?.prompt || ''),
    history: Array.isArray(payload?.history) ? payload.history : [],
    emit,
    requestApproval,
    signal: currentAbort.signal,
  });

  return { started: true };
});

ipcMain.handle('agent:stop', () => {
  currentAbort?.abort();
  currentAbort = null;
  for (const [, fn] of pendingApprovals) fn(false);
  pendingApprovals.clear();
  return { ok: true };
});

ipcMain.handle('agent:confirm', (_event, { approvalId, approved }) => {
  const resolver = pendingApprovals.get(approvalId);
  if (resolver) resolver(Boolean(approved));
  return { ok: Boolean(resolver) };
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
