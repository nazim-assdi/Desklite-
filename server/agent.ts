import { GoogleGenAI } from '@google/genai';
import {
  deleteSandboxEntry,
  listSandboxEntries,
  readSandboxFile,
  runSandboxCommand,
  writeSandboxFile,
} from './sandbox';
import { browseWebpageLive } from './browser';
import { classifyCommandRisk } from '../src/utils/commandSafety';
import type {
  AgentStep,
  CitationSource,
  SuggestedCommand,
  TargetOS,
} from '../src/utils/types';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const MODEL_ID = 'gemini-helium';
const MAX_AGENT_ROUNDS = 4;

export type AgentEvent =
  | { type: 'step'; step: AgentStep }
  | {
      type: 'confirm';
      confirmation: {
        approvalId: string;
        tool: 'browser' | 'terminal' | 'files';
        label: string;
        detail: string;
      };
    }
  | { type: 'reply'; content: string; sources: CitationSource[]; suggestedCommands: SuggestedCommand[] }
  | { type: 'error'; message: string }
  | { type: 'done' };

function formatApiError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (!process.env.GEMINI_API_KEY) {
    return 'Gemini API key is not configured in Settings > Secrets.';
  }
  if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED') || msg.includes('403')) {
    return 'Please check your Gemini API key in Settings > Secrets and try again.';
  }
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
    return 'Rate limit reached. Please wait a moment and try again.';
  }
  return `Agent error: ${msg}`;
}

function extractCitations(interaction: any): CitationSource[] {
  const seen = new Set<string>();
  const sources: CitationSource[] = [];
  for (const step of interaction?.steps ?? []) {
    if (step.type === 'model_output') {
      for (const block of step.content ?? []) {
        if (block.type === 'text') {
          for (const ann of block.annotations ?? []) {
            if (ann.type === 'url_citation' && ann.url && !seen.has(ann.url)) {
              seen.add(ann.url);
              sources.push({ url: ann.url, title: ann.title });
            }
          }
        }
      }
    }
  }
  return sources;
}

function extractSuggestedCommands(text: string, defaultOs: TargetOS): SuggestedCommand[] {
  const commands: SuggestedCommand[] = [];
  const regex = /```(powershell|ps1|cmd|bat|bash|sh|zsh|shell|terminal)?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  let idx = 1;
  while ((match = regex.exec(text)) !== null && commands.length < 4) {
    const lang = (match[1] ?? '').toLowerCase();
    const rawBlock = match[2].trim();
    if (!rawBlock || rawBlock.length > 600 || rawBlock.split('\n').length > 8) continue;

    let osTarget: TargetOS = defaultOs;
    if (lang === 'powershell' || lang === 'ps1' || lang === 'cmd' || lang === 'bat') {
      osTarget = 'windows';
    } else if (lang === 'zsh') {
      osTarget = 'macos';
    } else if (lang === 'bash' || lang === 'sh') {
      osTarget = defaultOs === 'macos' ? 'macos' : 'linux';
    }

    const osLabel = osTarget === 'windows' ? 'Windows' : osTarget === 'macos' ? 'macOS' : 'Linux';
    commands.push({
      title: `Run on ${osLabel} (${idx++})`,
      command: rawBlock,
      os: osTarget,
      risk: classifyCommandRisk(rawBlock),
      explanation: 'Ready to paste into your computer terminal.',
    });
  }
  return commands;
}

const AGENT_TOOLS = [
  { type: 'google_search' as const },
  { type: 'url_context' as const },
  {
    type: 'function' as const,
    name: 'open_browser_url',
    description:
      'Open any public website URL in a real headless Chromium browser, extract its live rendered text, and capture a screenshot to show the user directly in chat.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Full public http:// or https:// URL to open in the browser.',
        },
      },
      required: ['url'],
    },
  },
  {
    type: 'function' as const,
    name: 'run_terminal_command',
    description:
      'Run a safe built-in command in the DeskLite cloud sandbox terminal. Allowed commands: help, ls, pwd, cat, head, wc, touch, mkdir, echo, date, whoami, uname, uptime, df, sysinfo, calc, find, node -v.',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'The exact sandbox terminal command to run.',
        },
      },
      required: ['command'],
    },
  },
  {
    type: 'function' as const,
    name: 'list_workspace_files',
    description: 'List files and folders inside the DeskLite workspace.',
    parameters: {
      type: 'object',
      properties: {
        folder: {
          type: 'string',
          description: 'Optional relative folder path. Omit or empty for root.',
        },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'read_workspace_file',
    description: 'Read a text file from the DeskLite workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative path of the file to read.',
        },
      },
      required: ['path'],
    },
  },
  {
    type: 'function' as const,
    name: 'write_workspace_file',
    description: 'Create or update a file inside the DeskLite workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative path of the file to save.',
        },
        content: {
          type: 'string',
          description: 'Full text content to write.',
        },
      },
      required: ['path', 'content'],
    },
  },
  {
    type: 'function' as const,
    name: 'delete_workspace_file',
    description: 'Delete a file or folder inside the DeskLite workspace when explicitly asked by the user.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative path of the file or folder to delete.',
        },
      },
      required: ['path'],
    },
  },
];

export interface AgentHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export async function runAutonomousAgent(params: {
  prompt: string;
  targetOs: TargetOS;
  history: AgentHistoryTurn[];
  emit: (event: AgentEvent) => void;
  requestApproval?: (req: {
    tool: 'browser' | 'terminal' | 'files';
    label: string;
    detail: string;
  }) => Promise<boolean>;
  signal?: AbortSignal;
}): Promise<void> {
  const { prompt, history, emit, requestApproval, signal } = params;
  const targetOs: TargetOS =
    params.targetOs === 'macos' || params.targetOs === 'linux' ? params.targetOs : 'windows';
  const osLabel =
    targetOs === 'windows' ? 'Windows (PowerShell)' : targetOs === 'macos' ? 'macOS (zsh)' : 'Linux (bash)';

  const systemInstruction = [
    'You are DeskLite, an autonomous AI computer agent inside a single clean chat interface.',
    'Always respond naturally in the exact language the user uses (English, Bangla, or Banglish).',
    'You can actually take actions on your own right now using your tools (and when "Ask first" is on, the app automatically asks the user Approve / Skip before each action):',
    '- `open_browser_url`: Actually opens a public website in a headless Chromium browser, reads live text, and shows the screenshot in chat.',
    '- `google_search` & `url_context`: Searches the live web and reads online docs, news, prices, or pages.',
    '- `run_terminal_command`: Runs safe terminal commands in the DeskLite cloud sandbox (ls, sysinfo, df, calc, cat, mkdir, touch, find, date, uptime, uname, node -v, etc.).',
    '- `list_workspace_files`, `read_workspace_file`, `write_workspace_file`, `delete_workspace_file`: Manages real files in the workspace.',
    '',
    'Be honest and practical about your boundary:',
    `- Inside this hosted web app, your live browser and terminal run in DeskLite's isolated cloud workspace — not directly on the user's physical ${osLabel} PC.`,
    `- For logged-in desktop automation on their own PC (like posting on Facebook or uploading to YouTube from their signed-in browser), kindly mention they can click "Get desktop app" in the header to download the native Electron + Playwright version that keeps their logins locally and asks before every action.`,
    `- Also provide ready-to-copy ${osLabel} commands inside a fenced code block whenever useful for tasks on their own computer.`,
    '- Never refuse unnecessarily! Do as much as possible right away with your real tools and keep your final reply concise, friendly, and clear.',
  ].join('\n');

  const safeHistory = Array.isArray(history)
    ? history
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        .slice(-6)
    : [];

  const historyText = safeHistory
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 1200)}`)
    .join('\n\n');

  const initialPrompt = historyText
    ? `Recent conversation:\n${historyText}\n\nLatest user request: ${prompt}`
    : prompt;

  const allSources: CitationSource[] = [];
  const addSources = (items: CitationSource[]) => {
    for (const s of items) {
      if (!allSources.some((existing) => existing.url === s.url)) {
        allSources.push(s);
      }
    }
  };

  let conversationSteps: any[] = [
    { type: 'user_input', content: [{ type: 'text', text: initialPrompt }] },
  ];

  const askPermission = async (
    tool: 'browser' | 'terminal' | 'files',
    label: string,
    detail: string,
  ): Promise<boolean> => {
    if (!requestApproval) return true;
    return requestApproval({ tool, label, detail });
  };

  try {
    let finalReply = '';

    for (let round = 0; round < MAX_AGENT_ROUNDS; round++) {
      if (signal?.aborted) {
        emit({ type: 'done' });
        return;
      }

      const interaction = await ai.interactions.create({
        model: MODEL_ID,
        input: round === 0 ? initialPrompt : conversationSteps,
        system_instruction: systemInstruction,
        tools: AGENT_TOOLS,
        store: false,
      });

      addSources(extractCitations(interaction));

      const functionCalls = (interaction.steps ?? []).filter(
        (step): step is Extract<typeof step, { type: 'function_call' }> =>
          step.type === 'function_call',
      );

      if (functionCalls.length === 0) {
        finalReply = interaction.output_text?.trim() || 'Done.';
        break;
      }

      conversationSteps = [...conversationSteps, ...(interaction.steps ?? [])];

      const resultSteps = [];
      for (const call of functionCalls.slice(0, 5)) {
        if (signal?.aborted) {
          emit({ type: 'done' });
          return;
        }
        const args = (call.arguments ?? {}) as Record<string, unknown>;
        const stepId = `step-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

        try {
          if (call.name === 'open_browser_url') {
            const targetUrl = String(args.url ?? '');
            const allowed = await askPermission(
              'browser',
              `Open ${targetUrl}`,
              'Opens this public page in the browser and captures a screenshot.',
            );
            if (!allowed) {
              emit({
                type: 'step',
                step: { id: stepId, tool: 'browser', label: `Skipped ${targetUrl}`, status: 'error' },
              });
              resultSteps.push({
                type: 'function_result' as const,
                call_id: call.id,
                name: call.name,
                result: JSON.stringify({ skipped: true, reason: 'User skipped this action.' }),
              });
              continue;
            }
            emit({
              type: 'step',
              step: { id: stepId, tool: 'browser', label: `Opening ${targetUrl}`, status: 'running' },
            });
            const browsed = await browseWebpageLive(targetUrl);
            emit({
              type: 'step',
              step: {
                id: stepId,
                tool: 'browser',
                label: `Opened ${browsed.title}`,
                status: 'done',
                detail: browsed.url,
                output: browsed.snippet.slice(0, 500),
                screenshotUrl: browsed.screenshotUrl,
              },
            });
            addSources([{ url: browsed.url, title: browsed.title }]);
            resultSteps.push({
              type: 'function_result' as const,
              call_id: call.id,
              name: call.name,
              result: JSON.stringify({
                url: browsed.url,
                title: browsed.title,
                text: browsed.snippet,
                screenshotCaptured: Boolean(browsed.screenshotUrl),
              }),
            });
          } else if (call.name === 'run_terminal_command') {
            const cmd = String(args.command ?? '');
            const allowed = await askPermission(
              'terminal',
              `Run "${cmd}"`,
              'Executes inside the isolated DeskLite sandbox workspace.',
            );
            if (!allowed) {
              emit({
                type: 'step',
                step: { id: stepId, tool: 'terminal', label: `Skipped "${cmd}"`, status: 'error' },
              });
              resultSteps.push({
                type: 'function_result' as const,
                call_id: call.id,
                name: call.name,
                result: JSON.stringify({ skipped: true, reason: 'User skipped this command.' }),
              });
              continue;
            }
            emit({
              type: 'step',
              step: { id: stepId, tool: 'terminal', label: `Running "${cmd}"`, status: 'running' },
            });
            const res = await runSandboxCommand(cmd);
            const ok = res.exitCode === 0;
            emit({
              type: 'step',
              step: {
                id: stepId,
                tool: 'terminal',
                label: `Ran "${cmd}"`,
                status: ok ? 'done' : 'error',
                detail: `exit ${res.exitCode} · ${res.durationMs}ms`,
                output: (ok ? res.stdout : res.stderr).slice(0, 1200),
              },
            });
            resultSteps.push({
              type: 'function_result' as const,
              call_id: call.id,
              name: call.name,
              result: JSON.stringify(res),
            });
          } else if (call.name === 'list_workspace_files') {
            const folder = typeof args.folder === 'string' ? args.folder : '';
            emit({
              type: 'step',
              step: { id: stepId, tool: 'files', label: `Listing ${folder || 'workspace'}`, status: 'running' },
            });
            const items = await listSandboxEntries(folder);
            emit({
              type: 'step',
              step: {
                id: stepId,
                tool: 'files',
                label: `Listed ${folder || 'workspace'}`,
                status: 'done',
                detail: `${items.length} item${items.length === 1 ? '' : 's'}`,
                output: items.map((i) => `${i.type === 'directory' ? '[DIR]' : '[FILE]'} ${i.path}`).join('\n'),
              },
            });
            resultSteps.push({
              type: 'function_result' as const,
              call_id: call.id,
              name: call.name,
              result: JSON.stringify({ items }),
            });
          } else if (call.name === 'read_workspace_file') {
            const filePath = String(args.path ?? '');
            emit({
              type: 'step',
              step: { id: stepId, tool: 'files', label: `Reading ${filePath}`, status: 'running' },
            });
            const file = await readSandboxFile(filePath);
            emit({
              type: 'step',
              step: {
                id: stepId,
                tool: 'files',
                label: `Read ${file.path}`,
                status: 'done',
                detail: `${file.size} bytes`,
                output: file.content.slice(0, 1000),
              },
            });
            resultSteps.push({
              type: 'function_result' as const,
              call_id: call.id,
              name: call.name,
              result: JSON.stringify(file),
            });
          } else if (call.name === 'write_workspace_file') {
            const filePath = String(args.path ?? '');
            const content = String(args.content ?? '');
            const allowed = await askPermission(
              'files',
              `Save "${filePath}"`,
              `Writes ${content.length} characters into the workspace folder.`,
            );
            if (!allowed) {
              emit({
                type: 'step',
                step: { id: stepId, tool: 'files', label: `Skipped saving "${filePath}"`, status: 'error' },
              });
              resultSteps.push({
                type: 'function_result' as const,
                call_id: call.id,
                name: call.name,
                result: JSON.stringify({ skipped: true, reason: 'User skipped saving this file.' }),
              });
              continue;
            }
            emit({
              type: 'step',
              step: { id: stepId, tool: 'files', label: `Saving ${filePath}`, status: 'running' },
            });
            const saved = await writeSandboxFile(filePath, content);
            emit({
              type: 'step',
              step: {
                id: stepId,
                tool: 'files',
                label: `Saved ${saved.path}`,
                status: 'done',
                detail: `${saved.size} bytes`,
                output: content.slice(0, 800),
              },
            });
            resultSteps.push({
              type: 'function_result' as const,
              call_id: call.id,
              name: call.name,
              result: JSON.stringify({ saved }),
            });
          } else if (call.name === 'delete_workspace_file') {
            const filePath = String(args.path ?? '');
            const allowed = await askPermission(
              'files',
              `Delete "${filePath}"`,
              'Removes this file or folder from the workspace permanently.',
            );
            if (!allowed) {
              emit({
                type: 'step',
                step: { id: stepId, tool: 'files', label: `Skipped deleting "${filePath}"`, status: 'error' },
              });
              resultSteps.push({
                type: 'function_result' as const,
                call_id: call.id,
                name: call.name,
                result: JSON.stringify({ skipped: true, reason: 'User skipped deleting this file.' }),
              });
              continue;
            }
            emit({
              type: 'step',
              step: { id: stepId, tool: 'files', label: `Deleting ${filePath}`, status: 'running' },
            });
            await deleteSandboxEntry(filePath);
            emit({
              type: 'step',
              step: {
                id: stepId,
                tool: 'files',
                label: `Deleted ${filePath}`,
                status: 'done',
              },
            });
            resultSteps.push({
              type: 'function_result' as const,
              call_id: call.id,
              name: call.name,
              result: JSON.stringify({ ok: true, deleted: filePath }),
            });
          } else {
            resultSteps.push({
              type: 'function_result' as const,
              call_id: call.id,
              name: call.name,
              result: JSON.stringify({ error: `Unknown tool: ${call.name}` }),
            });
          }
        } catch (toolErr) {
          const errMsg = toolErr instanceof Error ? toolErr.message : 'Action failed.';
          emit({
            type: 'step',
            step: {
              id: stepId,
              tool: call.name === 'open_browser_url' ? 'browser' : call.name === 'run_terminal_command' ? 'terminal' : 'files',
              label: `${call.name} failed`,
              status: 'error',
              output: errMsg,
            },
          });
          resultSteps.push({
            type: 'function_result' as const,
            call_id: call.id,
            name: call.name,
            result: JSON.stringify({ error: errMsg }),
          });
        }
      }

      conversationSteps = [...conversationSteps, ...resultSteps];
      finalReply = interaction.output_text?.trim() || finalReply;
    }

    const content = finalReply || 'Finished the requested steps above.';
    emit({
      type: 'reply',
      content,
      sources: allSources,
      suggestedCommands: extractSuggestedCommands(content, targetOs),
    });
    emit({ type: 'done' });
  } catch (err) {
    emit({ type: 'error', message: formatApiError(err) });
    emit({ type: 'done' });
  }
}
