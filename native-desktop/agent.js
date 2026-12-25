import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { shell } from 'electron';
import { GoogleGenAI } from '@google/genai';
import { DEFAULT_GEMINI_MODEL, discoverGeminiModelFallbackChain, getGeminiFallbackReason } from './model-fallback.js';
import {
  openBrowser,
  readBrowserPage,
  clickBrowserElement,
  typeBrowserText,
  uploadBrowserFile,
  closeBrowser,
  getBrowserScreenshot,
} from './browser.js';

const execFileAsync = promisify(execFile);
const MAX_AGENT_ROUNDS = 8;
const MAX_TOOL_CALLS_PER_ROUND = 5;
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;

function normalizeLocalPath(rawPath) {
  let value = String(rawPath || '').trim();
  if (!value) throw new Error('A file or folder path is required.');
  if (value === '~') value = os.homedir();
  else if (value.startsWith('~/') || value.startsWith('~\\')) value = path.join(os.homedir(), value.slice(2));
  return path.resolve(value);
}

function formatApiError(error) {
  if (error?.code === 'GEMINI_FALLBACK_EXHAUSTED') {
    return String(error.message || 'All configured Gemini fallback models failed.');
  }

  const rawMessage = error instanceof Error ? error.message : String(error);
  const nestedMessage =
    error?.error?.error?.message ||
    error?.error?.message ||
    error?.cause?.message ||
    rawMessage;
  const detail = String(nestedMessage || rawMessage).replace(/\s+/g, ' ').slice(0, 900);
  const status = Number(error?.status || error?.statusCode || error?.error?.code || 0);

  if (/API_KEY_INVALID|invalid api key|api key not valid|UNAUTHENTICATED/i.test(detail)) {
    return 'Gemini API key is invalid. Open Settings and check the saved key.';
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|429|quota|rate.?limit|too_many_requests/i.test(detail)) {
    return 'Gemini quota or rate limit reached. DeskLite could not switch to an available fallback model. Check https://aistudio.google.com/rate-limit and your project billing limits.';
  }
  if (status === 503 || status === 529 || /high demand|overloaded|temporarily unavailable/i.test(detail)) {
    return 'Gemini is temporarily busy and no fallback model was available. Try again shortly. ' + detail;
  }
  if (/PERMISSION_DENIED|403|not authorized/i.test(detail)) {
    return 'Gemini denied access to the selected model and its fallbacks. Check model access and your API key.';
  }
  if (/NOT_FOUND|404/i.test(detail)) return 'The selected Gemini model was not found. DeskLite tried its compatible fallback models, but none were available.';
  return detail.slice(0, 1200) || 'DeskLite could not complete this task.';
}

async function createStreamedInteraction(ai, request, emit) {
  const stream = await ai.interactions.create({ ...request, stream: true });
  const steps = [];
  let interaction = null;
  let interactionId = null;
  let outputText = '';
  const argumentChunks = new Map();

  for await (const event of stream) {
    if (!event || typeof event !== 'object') continue;

    if (event.event_type === 'interaction.created') {
      interactionId = event.interaction?.id || interactionId;
      continue;
    }

    if (event.event_type === 'step.start') {
      const index = Number(event.index);
      if (Number.isFinite(index)) steps[index] = { ...(event.step || {}) };
      continue;
    }

    if (event.event_type === 'step.delta') {
      const index = Number(event.index);
      const step = Number.isFinite(index) ? (steps[index] ||= {}) : null;
      const delta = event.delta || {};
      if (!step) continue;

      if (delta.type === 'text' && step.type === 'model_output') {
        const text = String(delta.text || '');
        if (!Array.isArray(step.content)) step.content = [];
        let textBlock = step.content.find((block) => block?.type === 'text');
        if (!textBlock) {
          textBlock = { type: 'text', text: '' };
          step.content.push(textBlock);
        }
        textBlock.text = String(textBlock.text || '') + text;
        outputText += text;
        if (text) emit({ type: 'delta', content: text });
      } else if (delta.type === 'arguments_delta') {
        argumentChunks.set(index, (argumentChunks.get(index) || '') + String(delta.arguments || ''));
      }
      continue;
    }

    if (event.event_type === 'step.stop') {
      const index = Number(event.index);
      if (Number.isFinite(index) && event.step && typeof event.step === 'object') {
        steps[index] = { ...(steps[index] || {}), ...event.step };
      }
      continue;
    }

    if (event.event_type === 'interaction.completed') {
      interaction = event.interaction || event;
      interactionId = interaction?.id || interactionId;
      continue;
    }

    if (event.event_type === 'error') {
      const message = event.error?.message || event.message || 'Gemini streaming request failed.';
      throw new Error(String(message));
    }
  }

  const completedSteps = Array.isArray(interaction?.steps) && interaction.steps.length
    ? interaction.steps
    : steps.filter(Boolean);

  for (let index = 0; index < completedSteps.length; index++) {
    const step = completedSteps[index];
    if (step?.type !== 'function_call') continue;

    const rawArguments = argumentChunks.get(index);
    if (rawArguments) {
      try {
        step.arguments = JSON.parse(rawArguments);
      } catch {
        throw new Error('Gemini returned incomplete tool-call arguments. Please retry the task.');
      }
    } else if (typeof step.arguments === 'string') {
      try {
        step.arguments = JSON.parse(step.arguments);
      } catch {
        throw new Error('Gemini returned invalid tool-call arguments. Please retry the task.');
      }
    } else if (!step.arguments || typeof step.arguments !== 'object') {
      step.arguments = {};
    }
  }

  return {
    ...(interaction || {}),
    id: interactionId,
    steps: completedSteps,
    output_text: typeof interaction?.output_text === 'string' ? interaction.output_text : outputText,
  };
}

async function createInteractionWithFallback(ai, request, preferredModel, emit, signal) {
  const candidates = await discoverGeminiModelFallbackChain(ai, preferredModel);
  const failures = [];

  for (let index = 0; index < candidates.length; index++) {
    if (signal?.aborted) throw new Error('Task stopped by the user.');

    const currentModel = candidates[index];
    try {
      const interaction = await createStreamedInteraction(ai, { ...request, model: currentModel }, emit);
      return { interaction, model: currentModel };
    } catch (error) {
      const reason = getGeminiFallbackReason(error);
      if (!reason) throw error;

      failures.push({ model: currentModel, reason });
      const nextModel = candidates[index + 1];
      if (!nextModel) {
        const summary = failures.map((failure) => failure.model + ' (' + failure.reason + ')').join('; ');
        const exhausted = new Error(
          'All compatible Gemini models failed: ' + summary +
          '. A project-wide daily quota, spend cap, or billing restriction can affect every model. Check https://aistudio.google.com/rate-limit and your AI Studio usage/billing page.'
        );
        exhausted.code = 'GEMINI_FALLBACK_EXHAUSTED';
        throw exhausted;
      }

      emit({
        type: 'fallback',
        fromModel: currentModel,
        toModel: nextModel,
        message: currentModel + ' hit a ' + reason + '; switching to ' + nextModel + '.',
      });
    }
  }

  throw new Error('No compatible Gemini model was available.');
}

function summarizeToolResult(response) {
  try {
    const value = JSON.parse(response.result || '{}');
    if (typeof value.content === 'string') value.content = value.content.slice(0, 260);
    if (typeof value.text === 'string') value.text = value.text.slice(0, 260);
    return JSON.stringify(value).slice(0, 600);
  } catch {
    return String(response.result || '').slice(0, 600);
  }
}

function extractCitations(interaction) {
  const sources = [];
  const seen = new Set();
  for (const step of interaction?.steps || []) {
    if (step.type !== 'model_output') continue;
    for (const block of step.content || []) {
      if (block.type !== 'text') continue;
      for (const annotation of block.annotations || []) {
        if (annotation.type === 'url_citation' && annotation.url && !seen.has(annotation.url)) {
          seen.add(annotation.url);
          sources.push({ url: annotation.url, title: annotation.title || annotation.url });
        }
      }
    }
  }
  return sources;
}

async function listLocalFiles(rawDirectory) {
  const directory = normalizeLocalPath(rawDirectory || os.homedir());
  const dirStat = await fs.stat(directory);
  if (!dirStat.isDirectory()) throw new Error('The requested path is not a folder.');
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const result = [];
  for (const entry of entries.slice(0, 120)) {
    if (entry.name === 'System Volume Information' || entry.name === '$Recycle.Bin') continue;
    const fullPath = path.join(directory, entry.name);
    try {
      const stat = await fs.lstat(fullPath);
      result.push({
        name: entry.name,
        path: fullPath,
        type: stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'directory' : 'file',
        size: stat.isFile() ? stat.size : 0,
        modified: stat.mtime.toISOString(),
      });
    } catch { /* Ignore entries that disappear or cannot be accessed. */ }
  }
  result.sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1);
  return { directory, entries: result, truncated: entries.length > 120 };
}

async function readLocalTextFile(rawPath) {
  const filePath = normalizeLocalPath(rawPath);
  const stat = await fs.lstat(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Only regular files can be read.');
  if (stat.size > MAX_TEXT_FILE_BYTES) throw new Error('This file is larger than the 2 MB text-reading limit.');
  const content = await fs.readFile(filePath, 'utf8');
  if (content.includes('\u0000')) throw new Error('This appears to be a binary file. DeskLite only reads text files.');
  return { path: filePath, size: stat.size, content };
}

async function writeLocalTextFile(rawPath, content) {
  const filePath = normalizeLocalPath(rawPath);
  if (typeof content !== 'string') throw new Error('File content must be text.');
  if (Buffer.byteLength(content, 'utf8') > MAX_TEXT_FILE_BYTES) throw new Error('Text files are limited to 2 MB.');
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = filePath + '.desklite-tmp-' + crypto.randomUUID();
  try {
    await fs.writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx' });
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
  return { path: filePath, size: Buffer.byteLength(content, 'utf8') };
}

function approvalToolFor(name) {
  if (name.startsWith('browser_')) return 'browser';
  if (name === 'run_local_command' || name === 'system_info') return 'terminal';
  return 'files';
}

const TOOLS = [
  { type: 'google_search' },
  { type: 'url_context' },
  {
    type: 'function', name: 'browser_open',
    description: 'Open a public website in the visible DeskLite Chromium window. Its cookies and sign-in sessions are saved locally.',
    parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  },
  {
    type: 'function', name: 'browser_read',
    description: 'Read the active browser page title, URL, visible text and form/control labels. Inspect a page before interacting with it.',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function', name: 'browser_click',
    description: 'Click a visible button or link using its text or a CSS selector. This always requires approval because it can submit, publish, send or delete.',
    parameters: { type: 'object', properties: { target: { type: 'string' }, reason: { type: 'string' } }, required: ['target', 'reason'] },
  },
  {
    type: 'function', name: 'browser_type',
    description: 'Fill an input by CSS selector, label, placeholder or aria-label. This always requires approval; do not enter passwords or payment details.',
    parameters: { type: 'object', properties: { selectorOrLabel: { type: 'string' }, text: { type: 'string' }, pressEnter: { type: 'boolean' } }, required: ['selectorOrLabel', 'text'] },
  },
  {
    type: 'function', name: 'browser_upload_file',
    description: 'Attach a local file to a website upload input. Always requires approval. Use an absolute local file path.',
    parameters: { type: 'object', properties: { filePath: { type: 'string' }, selector: { type: 'string' } }, required: ['filePath'] },
  },
  {
    type: 'function', name: 'browser_screenshot',
    description: 'Capture the visible DeskLite browser page and show it in the conversation.',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function', name: 'browser_close',
    description: 'Close the DeskLite browser window.',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function', name: 'list_local_files',
    description: 'List a local folder on the user computer. Use an absolute path; omit directory to list the user home folder. File names and paths are returned to you for further actions.',
    parameters: { type: 'object', properties: { directory: { type: 'string' } } },
  },
  {
    type: 'function', name: 'read_local_file',
    description: 'Read a local text file (maximum 2 MB). Always requires the user to approve access to the file.',
    parameters: { type: 'object', properties: { filePath: { type: 'string' } }, required: ['filePath'] },
  },
  {
    type: 'function', name: 'write_local_file',
    description: 'Create or overwrite a local text file. Always requires approval and shows the target path.',
    parameters: { type: 'object', properties: { filePath: { type: 'string' }, content: { type: 'string' } }, required: ['filePath', 'content'] },
  },
  {
    type: 'function', name: 'create_local_folder',
    description: 'Create a local folder. Always requires approval.',
    parameters: { type: 'object', properties: { folderPath: { type: 'string' } }, required: ['folderPath'] },
  },
  {
    type: 'function', name: 'rename_local_path',
    description: 'Rename or move a local file or folder to a new absolute path. Always requires approval.',
    parameters: { type: 'object', properties: { currentPath: { type: 'string' }, newPath: { type: 'string' } }, required: ['currentPath', 'newPath'] },
  },
  {
    type: 'function', name: 'delete_local_path',
    description: 'Permanently delete a local file or folder. Always requires approval. Never use this for cleanup unless directly requested.',
    parameters: { type: 'object', properties: { targetPath: { type: 'string' } }, required: ['targetPath'] },
  },
  {
    type: 'function', name: 'open_local_path',
    description: 'Open a local file or folder in its default Windows application. Always requires approval.',
    parameters: { type: 'object', properties: { targetPath: { type: 'string' } }, required: ['targetPath'] },
  },
  {
    type: 'function', name: 'system_info',
    description: 'Return basic operating system, CPU, memory and Node runtime information.',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function', name: 'run_local_command',
    description: 'Execute a local program on the user computer using an executable path and an argument array, with no shell interpolation. Always requires explicit approval. Explain what it will do.',
    parameters: { type: 'object', properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, reason: { type: 'string' }, cwd: { type: 'string' } }, required: ['command', 'reason'] },
  },
];

function createStep(emit, id, tool, label, status, detail, output, imageDataUrl) {
  emit({ type: 'step', step: { id, tool, label, status, ...(detail ? { detail } : {}), ...(output ? { output } : {}), ...(imageDataUrl ? { imageDataUrl } : {}) } });
}

async function executeTool(call, context) {
  const args = call.arguments && typeof call.arguments === 'object' ? call.arguments : {};
  const { emit, requestApproval, askFirst, signal } = context;
  const name = call.name;
  const stepId = crypto.randomUUID();
  const stepTool = approvalToolFor(name);
  const result = (value) => ({ type: 'function_result', call_id: call.id, name, result: JSON.stringify(value) });
  const checkAbort = () => { if (signal?.aborted) throw new Error('Task stopped by the user.'); };
  const approve = async (label, detail, force = false) => {
    const shouldAsk = force || askFirst;
    const allowed = !shouldAsk
      ? true
      : typeof requestApproval === 'function'
        ? await requestApproval({ tool: stepTool, label, detail })
        : false;
    if (!allowed) {
      createStep(emit, stepId, stepTool, 'Skipped: ' + label, 'error');
      return false;
    }
    return true;
  };

  try {
    checkAbort();
    if (name === 'browser_open') {
      const url = String(args.url || '');
      if (!(await approve('Open website: ' + url, 'Opens this address in the visible DeskLite browser.'))) return result({ skipped: true });
      createStep(emit, stepId, 'browser', 'Opening ' + url, 'running');
      const opened = await openBrowser(url);
      createStep(emit, stepId, 'browser', 'Opened ' + opened.title, 'done', opened.url, '', opened.screenshot);
      return result({ url: opened.url, title: opened.title });
    }
    if (name === 'browser_read') {
      createStep(emit, stepId, 'browser', 'Reading active browser page', 'running');
      const page = await readBrowserPage();
      createStep(emit, stepId, 'browser', 'Read ' + (page.title || page.url), 'done', page.url, page.text.slice(0, 1200));
      return result(page);
    }
    if (name === 'browser_click') {
      const target = String(args.target || '');
      const reason = String(args.reason || 'Click the requested browser control.');
      if (!(await approve('Click browser control: ' + target, reason, true))) return result({ skipped: true });
      createStep(emit, stepId, 'browser', 'Clicking ' + target, 'running');
      const clicked = await clickBrowserElement(target);
      createStep(emit, stepId, 'browser', 'Clicked ' + clicked.clicked, 'done', clicked.url, '', clicked.screenshot);
      return result({ clicked: clicked.clicked, url: clicked.url });
    }
    if (name === 'browser_type') {
      const selector = String(args.selectorOrLabel || '');
      const value = String(args.text || '');
      if (!(await approve('Type into browser field: ' + selector, 'The following text will be entered into the active website: ' + value.slice(0, 160), true))) return result({ skipped: true });
      createStep(emit, stepId, 'browser', 'Entering text in ' + selector, 'running');
      const typed = await typeBrowserText(selector, value, args.pressEnter === true);
      createStep(emit, stepId, 'browser', 'Entered text in ' + selector, 'done', JSON.stringify(typed));
      return result({ ok: true, ...typed });
    }
    if (name === 'browser_upload_file') {
      const filePath = normalizeLocalPath(args.filePath);
      if (!(await approve('Upload local file', filePath, true))) return result({ skipped: true });
      createStep(emit, stepId, 'browser', 'Attaching ' + path.basename(filePath), 'running');
      const uploaded = await uploadBrowserFile(filePath, String(args.selector || 'input[type="file"]'));
      createStep(emit, stepId, 'browser', 'Attached ' + uploaded.fileName, 'done', uploaded.size + ' bytes');
      return result(uploaded);
    }
    if (name === 'browser_screenshot') {
      const shot = await getBrowserScreenshot();
      createStep(emit, stepId, 'browser', 'Captured browser screenshot', 'done', shot.url, '', shot.screenshot);
      return result({ url: shot.url, screenshotCaptured: true });
    }
    if (name === 'browser_close') {
      if (!(await approve('Close DeskLite browser', 'Closes the browser window; its saved sign-in session remains on this PC.'))) return result({ skipped: true });
      await closeBrowser();
      createStep(emit, stepId, 'browser', 'Closed DeskLite browser', 'done');
      return result({ closed: true });
    }
    if (name === 'list_local_files') {
      const directory = String(args.directory || os.homedir());
      if (!(await approve('List local folder', directory, true))) return result({ skipped: true });
      createStep(emit, stepId, 'files', 'Listing ' + directory, 'running');
      const listing = await listLocalFiles(directory);
      const output = listing.entries.map((entry) => (entry.type === 'directory' ? '[DIR] ' : entry.type === 'symlink' ? '[LINK] ' : '[FILE] ') + entry.name + (entry.type === 'file' ? ' (' + entry.size + ' bytes)' : '')).join('\n');
      createStep(emit, stepId, 'files', 'Listed ' + listing.entries.length + ' items', 'done', listing.directory, output.slice(0, 5000));
      return result(listing);
    }
    if (name === 'read_local_file') {
      const filePath = normalizeLocalPath(args.filePath);
      if (!(await approve('Read local file', filePath, true))) return result({ skipped: true });
      createStep(emit, stepId, 'files', 'Reading ' + path.basename(filePath), 'running');
      const file = await readLocalTextFile(filePath);
      createStep(emit, stepId, 'files', 'Read ' + path.basename(filePath), 'done', filePath, file.content.slice(0, 1200));
      return result(file);
    }
    if (name === 'write_local_file') {
      const filePath = normalizeLocalPath(args.filePath);
      const content = String(args.content ?? '');
      if (!(await approve('Write or overwrite local file', filePath, true))) return result({ skipped: true });
      createStep(emit, stepId, 'files', 'Writing ' + path.basename(filePath), 'running');
      const saved = await writeLocalTextFile(filePath, content);
      createStep(emit, stepId, 'files', 'Saved ' + path.basename(filePath), 'done', filePath, saved.size + ' bytes');
      return result(saved);
    }
    if (name === 'create_local_folder') {
      const folderPath = normalizeLocalPath(args.folderPath);
      if (!(await approve('Create local folder', folderPath, true))) return result({ skipped: true });
      await fs.mkdir(folderPath, { recursive: true });
      createStep(emit, stepId, 'files', 'Created folder ' + path.basename(folderPath), 'done', folderPath);
      return result({ path: folderPath, created: true });
    }
    if (name === 'rename_local_path') {
      const currentPath = normalizeLocalPath(args.currentPath);
      const newPath = normalizeLocalPath(args.newPath);
      if (!(await approve('Move or rename local item', currentPath + '\n→ ' + newPath, true))) return result({ skipped: true });
      await fs.access(currentPath);
      const destinationExists = await fs.access(newPath).then(() => true).catch(() => false);
      if (destinationExists) throw new Error('The destination already exists. Choose a different target path.');
      await fs.mkdir(path.dirname(newPath), { recursive: true });
      await fs.rename(currentPath, newPath);
      createStep(emit, stepId, 'files', 'Moved ' + path.basename(currentPath), 'done', newPath);
      return result({ from: currentPath, to: newPath });
    }
    if (name === 'delete_local_path') {
      const targetPath = normalizeLocalPath(args.targetPath);
      if (targetPath === path.parse(targetPath).root) throw new Error('Refusing to delete a drive root.');
      if (!(await approve('Permanently delete local item', targetPath, true))) return result({ skipped: true });
      await fs.rm(targetPath, { recursive: true, force: false });
      createStep(emit, stepId, 'files', 'Deleted ' + path.basename(targetPath), 'done', targetPath);
      return result({ deleted: targetPath });
    }
    if (name === 'open_local_path') {
      const targetPath = normalizeLocalPath(args.targetPath);
      if (!(await approve('Open local item', targetPath, true))) return result({ skipped: true });
      const error = await shell.openPath(targetPath);
      if (error) throw new Error(error);
      createStep(emit, stepId, 'files', 'Opened ' + path.basename(targetPath), 'done', targetPath);
      return result({ opened: targetPath });
    }
    if (name === 'system_info') {
      const info = {
        platform: os.platform(), release: os.release(), architecture: os.arch(),
        cpu: os.cpus()[0]?.model || 'Unknown', logicalCores: os.cpus().length,
        totalMemoryMB: Math.round(os.totalmem() / 1048576),
        freeMemoryMB: Math.round(os.freemem() / 1048576),
        homeDirectory: os.homedir(),
      };
      createStep(emit, stepId, 'terminal', 'Read basic system information', 'done');
      return result(info);
    }
    if (name === 'run_local_command') {
      const command = String(args.command || '').trim();
      const cmdArgs = Array.isArray(args.args) ? args.args.map((arg) => String(arg)) : [];
      if (!command || command.length > 260 || cmdArgs.length > 80 || cmdArgs.some((arg) => arg.length > 4000)) {
        throw new Error('Invalid command or arguments.');
      }
      const cwd = args.cwd ? normalizeLocalPath(args.cwd) : os.homedir();
      const preview = [command, ...cmdArgs].map((part) => JSON.stringify(part)).join(' ');
      const reason = String(args.reason || 'Run the requested local command.');
      if (!(await approve('Run local command', preview + '\nWorking folder: ' + cwd + '\nReason: ' + reason, true))) return result({ skipped: true });
      createStep(emit, stepId, 'terminal', 'Running ' + command, 'running', cwd);
      try {
        const execution = await execFileAsync(command, cmdArgs, { cwd, shell: false, windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024, ...(signal ? { signal } : {}) });
        const output = String(execution.stdout || execution.stderr || '(Command completed without output.)').slice(0, 6000);
        createStep(emit, stepId, 'terminal', 'Finished ' + command, 'done', cwd, output);
        return result({ exitCode: 0, stdout: execution.stdout, stderr: execution.stderr, cwd });
      } catch (error) {
        const execError = error;
        const output = String(execError.stdout || execError.stderr || execError.message || 'Command failed.').slice(0, 6000);
        createStep(emit, stepId, 'terminal', 'Command failed: ' + command, 'error', cwd, output);
        return result({ exitCode: typeof execError.code === 'number' ? execError.code : 1, stdout: execError.stdout || '', stderr: execError.stderr || execError.message || 'Command failed.', cwd });
      }
    }
    return result({ error: 'Unknown tool: ' + name });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Action failed.';
    createStep(emit, stepId, stepTool, name.replaceAll('_', ' ') + ' failed', 'error', '', message);
    return result({ error: message });
  }
}

export async function runDesktopAgent({ prompt, history = [], emit, requestApproval, signal, apiKey, model, askFirst = true }) {
  if (!apiKey) {
    emit({ type: 'error', message: 'Gemini API key is not configured. Open Settings and add your key.' });
    emit({ type: 'done' });
    return;
  }
  if (!String(prompt || '').trim()) {
    emit({ type: 'error', message: 'Tell DeskLite what you want it to do.' });
    emit({ type: 'done' });
    return;
  }

  const ai = new GoogleGenAI({ apiKey, httpOptions: {
      headers: { 'User-Agent': 'desklite-desktop' },
      retryOptions: {
        // Model fallback handles quota and service errors; avoid long nested retries.
        attempts: 1,
        initialDelay: 0,
        maxDelay: 0.2,
        httpStatusCodes: [408, 500, 502, 503, 504, 529],
      },
    } });
  const selectedModel = String(model || DEFAULT_GEMINI_MODEL);
  let activeModel = selectedModel;
  const systemInstruction = [
    'You are DeskLite, a careful native Windows computer assistant. The browser, files and terminal tools operate on the user computer, not a cloud sandbox.',
    'Reply naturally in the same language as the user: Bangla, Banglish or English.',
    'You can search the web, open and inspect websites in a visible persistent browser, and work with local files, folders, apps and Windows commands.',
    'Before interacting with a website, open it if needed and inspect its visible text and controls. Never claim an action succeeded unless its tool returned success.',
    'Always ask the user for approval before running any terminal command, clicking a web control, typing into a website, uploading a file, reading a local file, listing local folders, writing or overwriting a file, creating folders, moving/renaming/deleting items or opening a local file.',
    'The user approval card shows the exact action and its target. If the user skips it, do not retry the same action in another way.',
    'Never ask for or type passwords, one-time codes, banking credentials or payment card details. Let the user enter these privately.',
    'Do not perform posting, publishing, sending, purchases or other externally visible actions without a fresh explicit approval at the exact final click.',
    'Use absolute paths for local file operations. List a folder first when you do not know the exact path. Read only the file content needed for the task.',
    'For command execution, use an executable plus an argument array. Do not put multiple commands into a shell string. Explain the purpose and working directory.',
    'Do not delete broadly or use recursive deletion unless the user directly requested the exact target. Never delete a drive root or system folders.',
    'For ordinary questions, answer directly without calling tools. Use the fewest tools and rounds needed; never repeat a completed action. Prefer concise answers and avoid long internal deliberation.',
    'Keep actions focused, report limitations honestly, and give a concise summary of completed work.',
  ].join('\n');

  const safeHistory = Array.isArray(history)
    ? history.filter((item) => (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string').slice(-4)
    : [];
  const historyText = safeHistory.map((item) => (item.role === 'user' ? 'User: ' : 'Assistant: ') + item.content.slice(0, 1100)).join('\\n\\n');
  const initialPrompt = historyText ? 'Recent conversation context:\\n' + historyText + '\\n\\nLatest request:\\n' + prompt : String(prompt).trim();
  let previousRoundSteps = [];
  let previousRoundResults = [];
  const progressLog = [];
  const citations = [];
  const emittedUrls = new Set();
  let finalReply = '';
  let finished = false;

  try {
    for (let round = 0; round < MAX_AGENT_ROUNDS; round++) {
      if (signal?.aborted) {
        emit({ type: 'error', message: 'Task stopped.' });
        finished = true;
        break;
      }
      const continuationText = [
        progressLog.length ? 'Completed actions so far (do not repeat them):\\n' + progressLog.slice(-12).join('\\n') : '',
        'Continue from the most recent tool results. Keep the response concise and avoid unnecessary analysis.',
      ].filter(Boolean).join('\\n\\n');
      const requestInput = round === 0
        ? initialPrompt
        : [
            { type: 'user_input', content: [{ type: 'text', text: initialPrompt }] },
            ...previousRoundSteps,
            ...previousRoundResults,
            { type: 'user_input', content: [{ type: 'text', text: continuationText }] },
          ];
      const response = await createInteractionWithFallback(ai, {
        input: requestInput,
        system_instruction: systemInstruction,
        tools: TOOLS,
        store: false,
        generation_config: {
          thinking_level: activeModel === 'gemini-3.5-flash-lite' ? 'minimal' : 'low',
          max_output_tokens: 3072,
        },
      }, activeModel, emit, signal);
      activeModel = response.model;
      const interaction = response.interaction;
      for (const source of extractCitations(interaction)) {
        if (!emittedUrls.has(source.url)) { emittedUrls.add(source.url); citations.push(source); }
      }
      const calls = (interaction.steps || []).filter((step) => step.type === 'function_call');
      if (calls.length === 0) {
        finalReply = interaction.output_text?.trim() || finalReply || 'Completed.';
        finished = true;
        break;
      }
      const results = [];
      const roundCalls = calls.slice(0, MAX_TOOL_CALLS_PER_ROUND);
      previousRoundSteps = (interaction.steps || []).filter((step) =>
        ['function_call', 'google_search_call', 'google_search_result', 'model_output'].includes(step.type),
      );
      for (const call of roundCalls) {
        if (signal?.aborted) break;
        const response = await executeTool(call, { emit, requestApproval, askFirst, signal });
        results.push(response);
        progressLog.push(call.name + ': ' + summarizeToolResult(response));
      }
      previousRoundResults = results;
      finalReply = interaction.output_text?.trim() || finalReply;
    }
    if (signal?.aborted) {
      emit({ type: 'error', message: 'Task stopped by the user.' });
    } else if (!finished) {
      finalReply = (finalReply ? finalReply + '\n\n' : '') + 'I reached the action limit for one task. Review the completed steps above and tell me to continue.';
    }
    emit({ type: 'reply', content: finalReply || 'Completed the requested steps above.', sources: citations, suggestedCommands: [] });
    emit({ type: 'done' });
  } catch (error) {
    emit({ type: 'error', message: formatApiError(error) });
    emit({ type: 'done' });
  }
}
