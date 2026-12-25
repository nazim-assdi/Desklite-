import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { GoogleGenAI } from '@google/genai';

const execFileAsync = promisify(execFile);

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'desklite-desktop' } },
});

const MODEL_ID = 'gemini-helium';
const PROFILE_DIR = path.resolve(process.cwd(), 'browser-profile');
const MAX_ROUNDS = 10;

let browserContext = null;
let activePage = null;

async function getPage() {
  if (!browserContext) {
    await fs.mkdir(PROFILE_DIR, { recursive: true });
    browserContext = await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: false,
      viewport: { width: 1280, height: 800 },
    });
    browserContext.on('close', () => {
      browserContext = null;
      activePage = null;
    });
  }
  const pages = browserContext.pages();
  if (!activePage || activePage.isClosed()) {
    activePage = pages[0] || (await browserContext.newPage());
  }
  return activePage;
}

function assertHttpUrl(raw) {
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const parsed = new URL(withScheme);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }
  return parsed.toString();
}

const TOOLS = [
  { type: 'google_search' },
  {
    type: 'function',
    name: 'browser_open',
    description: 'Open any website (Facebook, YouTube, Gmail, etc.) in the visible persistent Chromium browser where user logins stay saved.',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string', description: 'URL to open' } },
      required: ['url'],
    },
  },
  {
    type: 'function',
    name: 'browser_read',
    description: 'Read the current page title, URL, visible text, and interactive button/input labels so you know what to click or fill.',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function',
    name: 'browser_click',
    description: 'Click a visible button or link by its exact or partial visible text or CSS selector. Always ask the user before clicking Post, Publish, Send, or Delete.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Visible text label of the button/link or CSS selector' },
        reason: { type: 'string', description: 'Short plain description of why you want to click this' },
      },
      required: ['target', 'reason'],
    },
  },
  {
    type: 'function',
    name: 'browser_type',
    description: 'Type text into an input box, search bar, caption field, or post composer.',
    parameters: {
      type: 'object',
      properties: {
        selectorOrLabel: { type: 'string', description: 'Placeholder, aria-label, or CSS selector' },
        text: { type: 'string', description: 'Text to enter' },
        pressEnter: { type: 'boolean', description: 'Press Enter after typing' },
      },
      required: ['selectorOrLabel', 'text'],
    },
  },
  {
    type: 'function',
    name: 'browser_upload_file',
    description: 'Attach a local file (e.g. a video for YouTube or image for Facebook) to the active file input on the page.',
    parameters: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Absolute path to the local file on this computer' },
        selector: { type: 'string', description: 'Optional CSS selector (defaults to input[type="file"])' },
      },
      required: ['filePath'],
    },
  },
  {
    type: 'function',
    name: 'browser_screenshot',
    description: 'Capture a screenshot of the current browser page and display it to the user in chat.',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function',
    name: 'run_local_command',
    description: 'Run a terminal command on the user’s local computer (always requires explicit user approval before running).',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Command executable (e.g. dir, ls, git, node, open, explorer)' },
        args: { type: 'array', items: { type: 'string' }, description: 'Arguments array' },
        reason: { type: 'string', description: 'What this command will do' },
      },
      required: ['command', 'reason'],
    },
  },
  {
    type: 'function',
    name: 'read_local_file',
    description: 'Read a text file from the user’s computer (asks permission first).',
    parameters: {
      type: 'object',
      properties: { filePath: { type: 'string' } },
      required: ['filePath'],
    },
  },
  {
    type: 'function',
    name: 'write_local_file',
    description: 'Create or update a text file on the user’s computer (asks permission first).',
    parameters: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['filePath', 'content'],
    },
  },
];

export async function runDesktopAgent({ prompt, history, emit, requestApproval, signal }) {
  if (!process.env.GEMINI_API_KEY) {
    emit({ type: 'error', message: 'Missing GEMINI_API_KEY in .env file.' });
    emit({ type: 'done' });
    return;
  }

  const systemInstruction = [
    'You are DeskLite Desktop, a native AI assistant running directly on the user’s own computer.',
    'Reply naturally in the user’s language (English, Bangla, or Banglish).',
    'You control a real persistent Chromium browser (where the user stays signed into Facebook, YouTube, Gmail, etc.), plus local terminal commands and files.',
    'Every sensitive or action tool automatically prompts the user for Approve / Skip before executing.',
    'If the user needs to log into Facebook/YouTube for the first time, open the site and kindly tell them to sign in inside the visible browser window, then tell you to continue.',
    'Always break down tasks step by step, inspect the page with browser_read before clicking or typing, confirm before posting/uploading/deleting, and keep replies concise.',
  ].join('\n');

  const safeHistory = (history || [])
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content)
    .slice(-8)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 1200)}`)
    .join('\n\n');

  const firstInput = safeHistory ? `History:\n${safeHistory}\n\nRequest: ${prompt}` : prompt;
  let conversationSteps = [{ type: 'user_input', content: [{ type: 'text', text: firstInput }] }];
  let finalReply = '';

  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (signal?.aborted) break;

      const interaction = await ai.interactions.create({
        model: MODEL_ID,
        input: round === 0 ? firstInput : conversationSteps,
        system_instruction: systemInstruction,
        tools: TOOLS,
        store: false,
      });

      const calls = (interaction.steps ?? []).filter((s) => s.type === 'function_call');
      if (calls.length === 0) {
        finalReply = interaction.output_text?.trim() || 'Done.';
        break;
      }

      conversationSteps = [...conversationSteps, ...(interaction.steps ?? [])];
      const resultSteps = [];

      for (const call of calls.slice(0, 6)) {
        if (signal?.aborted) break;
        const args = call.arguments || {};
        const stepId = crypto.randomUUID();

        const ask = async (label, detail) => {
          const approved = await requestApproval({
            approvalId: crypto.randomUUID(),
            tool: call.name.startsWith('browser') ? 'browser' : call.name.includes('command') ? 'terminal' : 'files',
            label,
            detail,
          });
          return approved;
        };

        try {
          if (call.name === 'browser_open') {
            const url = assertHttpUrl(String(args.url || ''));
            const ok = await ask(`Open ${url}`, 'Will open in your local browser window');
            if (!ok) {
              emit({ type: 'step', step: { id: stepId, tool: 'browser', label: `Skipped opening ${url}`, status: 'error' } });
              resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ skipped: true }) });
              continue;
            }
            emit({ type: 'step', step: { id: stepId, tool: 'browser', label: `Opening ${url}`, status: 'running' } });
            const page = await getPage();
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
            const title = await page.title();
            const img = await page.screenshot({ type: 'jpeg', quality: 65 });
            emit({
              type: 'step',
              step: {
                id: stepId,
                tool: 'browser',
                label: `Opened ${title || url}`,
                status: 'done',
                detail: url,
                imageDataUrl: `data:image/jpeg;base64,${img.toString('base64')}`,
              },
            });
            resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ url: page.url(), title }) });
          } else if (call.name === 'browser_read') {
            const page = await getPage();
            const info = await page.evaluate(() => ({
              title: document.title,
              url: location.href,
              text: (document.body?.innerText || '').slice(0, 3500),
              controls: Array.from(document.querySelectorAll('a,button,input,textarea,[role="button"],[contenteditable="true"]'))
                .slice(0, 40)
                .map((el) => ({
                  tag: el.tagName.toLowerCase(),
                  text: (el.textContent || '').trim().slice(0, 60),
                  placeholder: el.getAttribute('placeholder') || '',
                  aria: el.getAttribute('aria-label') || '',
                })),
            }));
            emit({ type: 'step', step: { id: stepId, tool: 'browser', label: `Read ${info.title || info.url}`, status: 'done' } });
            resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify(info) });
          } else if (call.name === 'browser_click') {
            const target = String(args.target || '');
            const reason = String(args.reason || target);
            const ok = await ask(`Click "${target}"`, reason);
            if (!ok) {
              emit({ type: 'step', step: { id: stepId, tool: 'browser', label: `Skipped clicking "${target}"`, status: 'error' } });
              resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ skipped: true }) });
              continue;
            }
            const page = await getPage();
            const byRole = page.getByRole('button', { name: target }).first();
            const byLink = page.getByRole('link', { name: target }).first();
            const byText = page.getByText(target, { exact: false }).first();
            if ((await byRole.count()) > 0) await byRole.click({ timeout: 8000 });
            else if ((await byLink.count()) > 0) await byLink.click({ timeout: 8000 });
            else if ((await byText.count()) > 0) await byText.click({ timeout: 8000 });
            else await page.locator(target).first().click({ timeout: 8000 });
            const img = await page.screenshot({ type: 'jpeg', quality: 65 });
            emit({
              type: 'step',
              step: {
                id: stepId,
                tool: 'browser',
                label: `Clicked "${target}"`,
                status: 'done',
                imageDataUrl: `data:image/jpeg;base64,${img.toString('base64')}`,
              },
            });
            resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ ok: true, url: page.url() }) });
          } else if (call.name === 'browser_type') {
            const sel = String(args.selectorOrLabel || '');
            const text = String(args.text || '');
            const ok = await ask(`Type into "${sel}"`, text.slice(0, 140));
            if (!ok) {
              emit({ type: 'step', step: { id: stepId, tool: 'browser', label: `Skipped typing`, status: 'error' } });
              resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ skipped: true }) });
              continue;
            }
            const page = await getPage();
            const byLabel = page.getByLabel(sel).first();
            const byPlaceholder = page.getByPlaceholder(sel).first();
            const target =
              (await byLabel.count()) > 0
                ? byLabel
                : (await byPlaceholder.count()) > 0
                  ? byPlaceholder
                  : page.locator(sel).first();
            await target.fill(text, { timeout: 8000 });
            if (args.pressEnter) await page.keyboard.press('Enter');
            emit({ type: 'step', step: { id: stepId, tool: 'browser', label: `Typed into "${sel}"`, status: 'done' } });
            resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ ok: true }) });
          } else if (call.name === 'browser_upload_file') {
            const filePath = String(args.filePath || '');
            const selector = String(args.selector || 'input[type="file"]');
            const ok = await ask(`Upload file to browser`, filePath);
            if (!ok) {
              emit({ type: 'step', step: { id: stepId, tool: 'browser', label: `Skipped upload`, status: 'error' } });
              resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ skipped: true }) });
              continue;
            }
            const page = await getPage();
            await page.locator(selector).first().setInputFiles(filePath);
            emit({ type: 'step', step: { id: stepId, tool: 'browser', label: `Attached ${path.basename(filePath)}`, status: 'done' } });
            resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ ok: true, filePath }) });
          } else if (call.name === 'browser_screenshot') {
            const page = await getPage();
            const img = await page.screenshot({ type: 'jpeg', quality: 70 });
            emit({
              type: 'step',
              step: {
                id: stepId,
                tool: 'browser',
                label: 'Captured browser screen',
                status: 'done',
                imageDataUrl: `data:image/jpeg;base64,${img.toString('base64')}`,
              },
            });
            resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ ok: true, url: page.url() }) });
          } else if (call.name === 'run_local_command') {
            const command = String(args.command || '');
            const cmdArgs = Array.isArray(args.args) ? args.args.map(String) : [];
            const reason = String(args.reason || 'Run local terminal command');
            const preview = [command, ...cmdArgs].join(' ');
            const ok = await ask(`Run: ${preview}`, reason);
            if (!ok) {
              emit({ type: 'step', step: { id: stepId, tool: 'terminal', label: `Skipped "${preview}"`, status: 'error' } });
              resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ skipped: true }) });
              continue;
            }
            emit({ type: 'step', step: { id: stepId, tool: 'terminal', label: `Running "${preview}"`, status: 'running' } });
            const { stdout, stderr } = await execFileAsync(command, cmdArgs, { shell: false, timeout: 20000 });
            const out = (stdout || stderr || '(done)').trim().slice(0, 2000);
            emit({ type: 'step', step: { id: stepId, tool: 'terminal', label: `Ran "${preview}"`, status: 'done', output: out } });
            resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ stdout, stderr }) });
          } else if (call.name === 'read_local_file') {
            const filePath = String(args.filePath || '');
            const ok = await ask(`Read file`, filePath);
            if (!ok) {
              resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ skipped: true }) });
              continue;
            }
            const content = (await fs.readFile(filePath, 'utf8')).slice(0, 8000);
            emit({ type: 'step', step: { id: stepId, tool: 'files', label: `Read ${path.basename(filePath)}`, status: 'done' } });
            resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ content }) });
          } else if (call.name === 'write_local_file') {
            const filePath = String(args.filePath || '');
            const content = String(args.content || '');
            const ok = await ask(`Write file`, filePath);
            if (!ok) {
              resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ skipped: true }) });
              continue;
            }
            await fs.mkdir(path.dirname(filePath), { recursive: true });
            await fs.writeFile(filePath, content, 'utf8');
            emit({ type: 'step', step: { id: stepId, tool: 'files', label: `Saved ${path.basename(filePath)}`, status: 'done' } });
            resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ ok: true, filePath }) });
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Action failed.';
          emit({ type: 'step', step: { id: stepId, tool: 'terminal', label: `${call.name} failed`, status: 'error', output: message } });
          resultSteps.push({ type: 'function_result', call_id: call.id, name: call.name, result: JSON.stringify({ error: message }) });
        }
      }

      conversationSteps = [...conversationSteps, ...resultSteps];
      finalReply = interaction.output_text?.trim() || finalReply;
    }

    emit({ type: 'reply', content: finalReply || 'Completed.' });
    emit({ type: 'done' });
  } catch (err) {
    emit({ type: 'error', message: err instanceof Error ? err.message : 'Agent error.' });
    emit({ type: 'done' });
  }
}
