import { app, BrowserWindow, ipcMain, safeStorage, shell } from 'electron';
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { runDesktopAgent } from './agent.js';
import { DEFAULT_GEMINI_MODEL, discoverGeminiModelFallbackChain, getGeminiFallbackReason } from './model-fallback.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SETTINGS_PATH = () => path.join(app.getPath('userData'), 'settings.json');
const DEFAULT_MODEL = DEFAULT_GEMINI_MODEL;
let mainWindow = null;
let currentAbort = null;
const pendingApprovals = new Map();

if (process.platform === 'win32') app.setAppUserModelId('com.ntech.desklite');

async function readStoredSettings() {
  try {
    return JSON.parse(await fs.readFile(SETTINGS_PATH(), 'utf8'));
  } catch {
    return { model: DEFAULT_MODEL };
  }
}

async function writeStoredSettings(settings) {
  const file = SETTINGS_PATH();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.tmp';
  await fs.writeFile(temp, JSON.stringify(settings, null, 2), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temp, file);
}

function decryptApiKey(settings) {
  if (!settings.apiKeyEncrypted) return '';
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows protected storage is unavailable. Restart DeskLite and try again.');
  }
  return safeStorage.decryptString(Buffer.from(settings.apiKeyEncrypted, 'base64'));
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120, height: 780, minWidth: 760, minHeight: 560,
    title: 'DeskLite', backgroundColor: '#f8fafc', autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'desklite-app.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.on('closed', () => { mainWindow = null; });

  const developmentMode = process.argv.includes('--dev') || Boolean(process.env.VITE_DEV_SERVER_URL);
  if (developmentMode) {
    const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173';
    await mainWindow.loadURL(devUrl);
    if (process.env.DESKLITE_DEVTOOLS === '1' || process.argv.includes('--devtools')) {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  } else {
    await mainWindow.loadFile(path.resolve(__dirname, '../dist/index.html'));
  }
}

ipcMain.handle('settings:get', async () => {
  const settings = await readStoredSettings();
  return {
    apiKeyConfigured: Boolean(settings.apiKeyEncrypted),
    model: typeof settings.model === 'string' ? settings.model : DEFAULT_MODEL,
    secureStorageAvailable: safeStorage.isEncryptionAvailable(),
    platform: process.platform,
  };
});

ipcMain.handle('settings:save', async (_event, payload = {}) => {
  const settings = await readStoredSettings();
  if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Windows protected storage is unavailable. Your API key was not saved.');
    }
    settings.apiKeyEncrypted = safeStorage.encryptString(payload.apiKey.trim()).toString('base64');
  }
  if (typeof payload.model === 'string' && /^[a-zA-Z0-9._-]{2,100}$/.test(payload.model.trim())) {
    settings.model = payload.model.trim();
  }
  await writeStoredSettings(settings);
  return { apiKeyConfigured: Boolean(settings.apiKeyEncrypted), model: settings.model || DEFAULT_MODEL };
});

ipcMain.handle('settings:clear-key', async () => {
  const settings = await readStoredSettings();
  delete settings.apiKeyEncrypted;
  await writeStoredSettings(settings);
  return { apiKeyConfigured: false };
});

ipcMain.handle('settings:test-key', async (_event, payload = {}) => {
  const settings = await readStoredSettings();
  const apiKey = typeof payload.apiKey === 'string' && payload.apiKey.trim()
    ? payload.apiKey.trim()
    : decryptApiKey(settings);
  const model = typeof payload.model === 'string' && payload.model.trim()
    ? payload.model.trim()
    : settings.model || DEFAULT_MODEL;
  if (!apiKey) throw new Error('Add your Gemini API key first.');
  const ai = new GoogleGenAI({ apiKey, httpOptions: {
      headers: { 'User-Agent': 'desklite-desktop' },
      retryOptions: {
        attempts: 1,
        initialDelay: 0,
        maxDelay: 0.2,
        httpStatusCodes: [408, 500, 502, 503, 504, 529],
      },
    } });
  const failures = [];
  const candidates = await discoverGeminiModelFallbackChain(ai, model);
  for (const candidate of candidates) {
    try {
      await ai.interactions.create({ model: candidate, input: 'Reply with the single word OK.' });
      return { ok: true, model: candidate };
    } catch (error) {
      const reason = getGeminiFallbackReason(error);
      if (!reason) throw error;
      failures.push(candidate + ' (' + reason + ')');
    }
  }
  throw new Error(
    'No Gemini model passed the connection test: ' + failures.join('; ') +
    '. Check your API key, model access, quota and billing at https://aistudio.google.com/rate-limit.'
  );
});

ipcMain.handle('agent:run', async (_event, payload = {}) => {
  if (currentAbort) currentAbort.abort();
  currentAbort = new AbortController();
  const settings = await readStoredSettings();
  let apiKey = '';
  try { apiKey = decryptApiKey(settings); } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not unlock the saved API key.';
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('agent:event', { type: 'error', message });
      mainWindow.webContents.send('agent:event', { type: 'done' });
    }
    return { started: false };
  }

  const emit = (data) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('agent:event', data);
  };

  const requestApproval = ({ tool, label, detail }) => new Promise((resolve) => {
    const approvalId = crypto.randomUUID();
    const timer = setTimeout(() => {
      pendingApprovals.delete(approvalId);
      resolve(false);
    }, 120000);
    pendingApprovals.set(approvalId, (approved) => {
      clearTimeout(timer);
      pendingApprovals.delete(approvalId);
      resolve(Boolean(approved));
    });
    emit({ type: 'confirm', confirmation: { approvalId, tool, label, detail, status: 'pending' } });
  });

  void runDesktopAgent({
    prompt: String(payload.prompt || ''),
    history: Array.isArray(payload.history) ? payload.history : [],
    askFirst: payload.askFirst !== false,
    apiKey,
    model: settings.model || DEFAULT_MODEL,
    emit,
    requestApproval,
    signal: currentAbort.signal,
  }).catch((error) => {
    emit({ type: 'error', message: error instanceof Error ? error.message : 'DeskLite could not complete this task.' });
    emit({ type: 'done' });
  });

  return { started: true };
});

ipcMain.handle('agent:stop', () => {
  currentAbort?.abort();
  currentAbort = null;
  for (const resolve of pendingApprovals.values()) resolve(false);
  pendingApprovals.clear();
  return { ok: true };
});

ipcMain.handle('agent:confirm', (_event, { approvalId, approved }) => {
  const resolver = pendingApprovals.get(String(approvalId));
  if (resolver) resolver(approved === true);
  return { ok: Boolean(resolver) };
});

app.whenReady().then(createWindow);
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) void createWindow();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => {
  currentAbort?.abort();
  for (const resolve of pendingApprovals.values()) resolve(false);
  pendingApprovals.clear();
});
