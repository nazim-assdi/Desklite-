import { BrowserWindow } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';

let browserWindow = null;

function normalizeBrowserUrl(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) throw new Error('Enter a website address.');
  const candidate = /^https?:\/\//i.test(value) ? value : 'https://' + value;
  let parsed;
  try { parsed = new URL(candidate); } catch { throw new Error('That website address is not valid.'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only HTTP and HTTPS websites are allowed.');
  if (parsed.username || parsed.password) throw new Error('Website addresses containing embedded credentials are blocked.');
  return parsed.toString();
}

function getBrowserWindow() {
  if (!browserWindow || browserWindow.isDestroyed()) {
    browserWindow = new BrowserWindow({
      width: 1180, height: 820, minWidth: 720, minHeight: 520,
      title: 'DeskLite Browser', autoHideMenuBar: true, show: false,
      backgroundColor: '#f8fafc',
      webPreferences: {
        partition: 'persist:desklite-browser',
        contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      },
    });
    browserWindow.once('ready-to-show', () => browserWindow?.show());
    browserWindow.webContents.on('will-navigate', (event, targetUrl) => {
      if (!/^https?:\/\//i.test(targetUrl)) event.preventDefault();
    });
    browserWindow.on('closed', () => { browserWindow = null; });
  }
  if (browserWindow.isMinimized()) browserWindow.restore();
  browserWindow.show();
  return browserWindow;
}

async function runPageScript(script, args = []) {
  const win = browserWindow;
  if (!win || win.isDestroyed() || win.webContents.isLoadingMainFrame()) {
    throw new Error('Open a website in the DeskLite browser first.');
  }
  return win.webContents.executeJavaScript('(' + script + ')(' + JSON.stringify(args) + ')', true);
}

async function captureBrowserScreenshot() {
  const win = browserWindow;
  if (!win || win.isDestroyed()) throw new Error('The DeskLite browser is not open.');
  const image = await win.webContents.capturePage();
  return 'data:image/jpeg;base64,' + image.toJPEG(68).toString('base64');
}

export async function openBrowser(url) {
  const safeUrl = normalizeBrowserUrl(url);
  const win = getBrowserWindow();
  await win.loadURL(safeUrl);
  const title = await win.webContents.executeJavaScript('document.title').catch(() => safeUrl);
  const screenshot = await captureBrowserScreenshot().catch(() => undefined);
  return { url: win.webContents.getURL(), title: title || safeUrl, screenshot };
}

export async function readBrowserPage() {
  return runPageScript(() => {
    const visible = (el) => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
    };
    return {
      title: document.title, url: location.href,
      text: (document.body?.innerText || '').slice(0, 6500),
      controls: Array.from(document.querySelectorAll('a,button,input,textarea,select,[role="button"],[contenteditable="true"]'))
        .filter(visible).slice(0, 70).map((el) => ({
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || el.textContent || '').trim().slice(0, 100),
          placeholder: el.getAttribute('placeholder') || '',
          aria: el.getAttribute('aria-label') || '',
          type: el.getAttribute('type') || '',
          name: el.getAttribute('name') || '',
          href: el.tagName === 'A' ? el.href : '',
        })),
    };
  });
}

export async function clickBrowserElement(target) {
  const result = await runPageScript((args) => {
    const needle = String(args[0] || '').trim();
    if (!needle) throw new Error('Choose a button, link, or CSS selector.');
    let selected = null;
    try { selected = document.querySelector(needle); } catch { /* treat as visible text */ }
    if (!selected) {
      const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],input[type="submit"],input[type="button"]'));
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      selected = candidates.find((el) => norm(el.innerText || el.textContent || el.value || el.getAttribute('aria-label')) === norm(needle))
        || candidates.find((el) => norm(el.innerText || el.textContent || el.value || el.getAttribute('aria-label')).includes(norm(needle)));
    }
    if (!selected) throw new Error('Could not find a visible button or link matching: ' + needle);
    const rect = selected.getBoundingClientRect();
    if (!rect.width || !rect.height) throw new Error('The matching control is not visible.');
    const label = (selected.innerText || selected.textContent || selected.getAttribute('aria-label') || selected.value || needle).trim().slice(0, 120);
    selected.scrollIntoView({ block: 'center', inline: 'center' });
    selected.click();
    return { clicked: label, url: location.href };
  }, [target]);
  await new Promise((resolve) => setTimeout(resolve, 350));
  return { ...result, screenshot: await captureBrowserScreenshot().catch(() => undefined) };
}

export async function typeBrowserText(selectorOrLabel, text, pressEnter = false) {
  const result = await runPageScript((args) => {
    const selector = String(args[0] || '').trim();
    const value = String(args[1] ?? '');
    let el = null;
    try { el = document.querySelector(selector); } catch { /* label/placeholder lookup below */ }
    if (!el) {
      const escaped = CSS.escape(selector);
      el = document.querySelector('[aria-label="' + escaped + '"], [placeholder="' + escaped + '"], [name="' + escaped + '"]');
    }
    if (!el) {
      const label = Array.from(document.querySelectorAll('label')).find((item) => (item.innerText || '').trim().toLowerCase() === selector.toLowerCase());
      if (label?.htmlFor) el = document.getElementById(label.htmlFor);
      if (!el && label) el = label.querySelector('input,textarea,select,[contenteditable="true"]');
    }
    if (!el) throw new Error('Could not find an input matching: ' + selector);
    if (el.disabled || el.readOnly) throw new Error('That input is disabled or read-only.');
    el.focus();
    if (el.isContentEditable) {
      el.textContent = value;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    } else {
      const proto = el.tagName === 'TEXTAREA'
        ? HTMLTextAreaElement.prototype
        : el.tagName === 'SELECT'
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, value); else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { tag: el.tagName.toLowerCase(), placeholder: el.getAttribute('placeholder') || '', length: value.length };
  }, [selectorOrLabel, text]);
  if (pressEnter) {
    const win = browserWindow;
    if (win && !win.isDestroyed()) {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'ENTER' });
      win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'ENTER' });
    }
  }
  return result;
}

export async function uploadBrowserFile(filePath, selector = 'input[type="file"]') {
  const win = browserWindow;
  if (!win || win.isDestroyed()) throw new Error('Open the upload page in the DeskLite browser first.');
  const resolved = path.resolve(String(filePath || ''));
  const stat = await fs.stat(resolved);
  if (!stat.isFile()) throw new Error('The selected upload path is not a file.');
  const debuggerApi = win.webContents.debugger;
  let attachedHere = false;
  try {
    if (!debuggerApi.isAttached()) {
      debuggerApi.attach('1.3');
      attachedHere = true;
    }
    const document = await debuggerApi.sendCommand('DOM.getDocument', { depth: -1, pierce: true });
    const node = await debuggerApi.sendCommand('DOM.querySelector', {
      nodeId: document.root.nodeId, selector: String(selector || 'input[type="file"]'),
    });
    if (!node.nodeId) throw new Error('Could not find the file upload input on this page.');
    await debuggerApi.sendCommand('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [resolved] });
    return { filePath: resolved, fileName: path.basename(resolved), size: stat.size };
  } finally {
    if (attachedHere && debuggerApi.isAttached()) debuggerApi.detach();
  }
}

export async function closeBrowser() {
  if (browserWindow && !browserWindow.isDestroyed()) browserWindow.close();
  browserWindow = null;
  return { closed: true };
}

export async function getBrowserScreenshot() {
  return { screenshot: await captureBrowserScreenshot(), url: browserWindow?.webContents.getURL() || '' };
}
