import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  Copy,
  ExternalLink,
  Moon,
  Plus,
  RotateCcw,
  Square,
  Sun,
  KeyRound,
  Settings,
  X,
  Eye,
  EyeOff,
} from 'lucide-react';
import type { DesktopEvent } from './utils/desktop';
import { RichText } from './components/RichText';
import { AgentStepList } from './components/AgentStepList';
import { isSafeHref } from './utils/urlSafety';
import type {
  AgentStep,
  ChatMessage,
  CitationSource,
  PendingConfirmation,
  SuggestedCommand,
  TargetOS,
} from './utils/types';

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function CommandCopyCard({
  item,
  onNotify,
}: {
  item: SuggestedCommand;
  onNotify: (msg: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(item.command);
      setCopied(true);
      onNotify('Copied command');
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      onNotify('Copy failed — select manually');
    }
  };

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-3">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="text-xs text-slate-600 dark:text-slate-300 truncate">
          <span className="font-semibold text-slate-900 dark:text-slate-100">{item.title}</span>
          <span className="mx-1.5" aria-hidden="true">·</span>
          <span
            className={
              item.risk === 'caution'
                ? 'text-amber-700 dark:text-amber-400 font-medium'
                : 'text-emerald-700 dark:text-emerald-400 font-medium'
            }
          >
            {item.risk === 'caution' ? 'Review first' : 'Safe'}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
        >
          {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="font-mono text-xs text-slate-800 dark:text-slate-200 bg-white dark:bg-slate-950 rounded border border-slate-200 dark:border-slate-800 px-3 py-2 overflow-x-auto slim-scroll">
        <code>{item.command}</code>
      </pre>
    </div>
  );
}

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() =>
    readJson<boolean>('desklite.darkMode', false),
  );
  const targetOs: TargetOS = 'windows';
  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    readJson<ChatMessage[]>('desklite.agentChat', []),
  );
  const [input, setInput] = useState('');
  const [validationError, setValidationError] = useState('');
  const [running, setRunning] = useState(false);
  const [askFirst, setAskFirst] = useState<boolean>(() =>
    readJson<boolean>('desklite.askFirst', true),
  );
  const [toast, setToast] = useState<string | null>(null);
  const isDesktop = typeof window !== 'undefined' && Boolean(window.desklite);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [apiKeySaved, setApiKeySaved] = useState(false);
  const [secureStorageAvailable, setSecureStorageAvailable] = useState(true);
  const [apiKeyVisible, setApiKeyVisible] = useState(false);
  const [apiKeyStatus, setApiKeyStatus] = useState('');
  const [apiKeyTesting, setApiKeyTesting] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [modelId, setModelId] = useState('gemini-helium');

  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 2200);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      window.localStorage.setItem('desklite.darkMode', JSON.stringify(darkMode));
    } catch {
      // ignore
    }
  }, [darkMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem('desklite.askFirst', JSON.stringify(askFirst));
    } catch {
      // ignore
    }
  }, [askFirst]);

  useEffect(() => {
    try {
      const toStore = messages
        .filter((m) => !m.streaming)
        .slice(-30)
        .map((message) => ({
          ...message,
          steps: message.steps?.map(({ imageDataUrl: _imageDataUrl, ...step }) => step),
        }));
      window.localStorage.setItem('desklite.agentChat', JSON.stringify(toStore));
    } catch {
      // ignore
    }
  }, [messages]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, running]);

  useEffect(() => {
    const api = window.desklite;
    if (!api) return;
    let active = true;
    api.getSettings().then((settings) => {
      if (!active) return;
      setApiKeySaved(settings.apiKeyConfigured);
      setModelId(settings.model || 'gemini-helium');
      setSecureStorageAvailable(settings.secureStorageAvailable);
    }).catch((error) => {
      if (active) setApiKeyStatus(error instanceof Error ? error.message : 'Could not load settings.');
    });

    const unsubscribe = api.onEvent((evt: DesktopEvent) => {
      if (evt.type === 'step' && evt.step) {
        setMessages((prev) => prev.map((message) => {
          if (!message.streaming) return message;
          const steps = message.steps ?? [];
          const index = steps.findIndex((step) => step.id === evt.step!.id);
          return {
            ...message,
            steps: index < 0 ? [...steps, evt.step!] : steps.map((step) => step.id === evt.step!.id ? evt.step! : step),
          };
        }));
      } else if (evt.type === 'confirm' && evt.confirmation) {
        setMessages((prev) => prev.map((message) => {
          if (!message.streaming) return message;
          const current = message.confirmations ?? [];
          if (current.some((item) => item.approvalId === evt.confirmation!.approvalId)) return message;
          return { ...message, confirmations: [...current, { ...evt.confirmation!, status: 'pending' }] };
        }));
      } else if (evt.type === 'fallback') {
        setMessages((prev) => prev.map((message) => message.streaming
          ? { ...message, content: '', sources: [], statusText: evt.message }
          : message));
      } else if (evt.type === 'delta') {
        setMessages((prev) => prev.map((message) => message.streaming
          ? { ...message, content: message.content + evt.content, statusText: undefined }
          : message));
      } else if (evt.type === 'reply') {
        setMessages((prev) => prev.map((message) => message.streaming
          ? {
              ...message,
              content: evt.content ?? '',
              sources: Array.isArray(evt.sources) ? evt.sources : [],
              suggestedCommands: Array.isArray(evt.suggestedCommands) ? evt.suggestedCommands : [],
              streaming: false,
              statusText: undefined,
            }
          : message));
      } else if (evt.type === 'error') {
        setMessages((prev) => prev.map((message) => message.streaming
          ? { ...message, content: evt.message || 'Something went wrong.', error: true, streaming: false, statusText: undefined }
          : message));
      } else if (evt.type === 'done') {
        setRunning(false);
        setMessages((prev) => prev.map((message) => message.streaming
          ? { ...message, streaming: false, content: message.content || 'Finished.' }
          : message));
        window.setTimeout(() => inputRef.current?.focus(), 40);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const stopRun = () => {
    if (window.desklite) void window.desklite.stopTask();
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
    setMessages((prev) =>
      prev.map((m) =>
        m.streaming
          ? {
              ...m,
              streaming: false,
              content: m.content || 'Stopped.',
              steps: m.steps?.map((s) =>
                s.status === 'running' ? { ...s, status: 'error', output: 'Cancelled by user.' } : s,
              ),
            }
          : m,
      ),
    );
  };

  const sendTask = async (rawPrompt: string) => {
    const prompt = rawPrompt.trim();
    if (!prompt) {
      setValidationError('Write what you want DeskLite to do.');
      return;
    }
    if (running) return;

    setValidationError('');
    setInput('');

    const now = new Date().toISOString();
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: prompt,
      createdAt: now,
    };
    const assistantId = `a-${Date.now() + 1}`;
    const placeholderMsg: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      steps: [],
      createdAt: now,
      streaming: true,
    };

    const history = messages
      .filter((m) => !m.error && !m.streaming && m.content)
      .slice(-4)
      .map((m) => ({ role: m.role, content: m.content.slice(0, 1100) }));

    setMessages((prev) => [...prev, userMsg, placeholderMsg]);
    setRunning(true);

    if (window.desklite) {
      try {
        await window.desklite.sendTask({ prompt, targetOs, history, askFirst });
      } catch (err) {
        setMessages((prev) => prev.map((message) => message.id === assistantId
          ? { ...message, content: err instanceof Error ? err.message : 'Unable to start DeskLite.', error: true, streaming: false }
          : message));
        setRunning(false);
      }
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch('/api/agent/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, targetOs, history, askFirst }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({ error: 'Request failed.' }));
        throw new Error(errData.error || 'Could not start task.');
      }

      const reader = res.body?.getReader();
      if (!reader) {
        throw new Error('Streaming response unavailable.');
      }

      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          let evt: any;
          try {
            evt = JSON.parse(trimmed);
          } catch {
            continue;
          }

          if (evt.type === 'step' && evt.step) {
            const incoming = evt.step as AgentStep;
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== assistantId) return m;
                const existing = m.steps ?? [];
                const idx = existing.findIndex((s) => s.id === incoming.id);
                const nextSteps =
                  idx === -1
                    ? [...existing, incoming]
                    : existing.map((s) => (s.id === incoming.id ? incoming : s));
                return { ...m, steps: nextSteps };
              }),
            );
          } else if (evt.type === 'confirm' && evt.confirmation) {
            const conf: PendingConfirmation = {
              approvalId: String(evt.confirmation.approvalId),
              tool: evt.confirmation.tool,
              label: String(evt.confirmation.label),
              detail: String(evt.confirmation.detail ?? ''),
              status: 'pending',
            };
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, confirmations: [...(m.confirmations ?? []), conf] }
                  : m,
              ),
            );
          } else if (evt.type === 'reply') {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: String(evt.content ?? ''),
                      sources: Array.isArray(evt.sources) ? (evt.sources as CitationSource[]) : [],
                      suggestedCommands: Array.isArray(evt.suggestedCommands)
                        ? (evt.suggestedCommands as SuggestedCommand[])
                        : [],
                      streaming: false,
                    }
                  : m,
              ),
            );
          } else if (evt.type === 'error') {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: String(evt.message ?? 'Something went wrong.'),
                      error: true,
                      streaming: false,
                    }
                  : m,
              ),
            );
          } else if (evt.type === 'done') {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId && m.streaming
                  ? { ...m, streaming: false, content: m.content || 'Done.' }
                  : m,
              ),
            );
          }
        }
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content: err instanceof Error ? err.message : 'Unable to complete task.',
                error: true,
                streaming: false,
              }
            : m,
        ),
      );
    } finally {
      abortRef.current = null;
      setRunning(false);
      window.setTimeout(() => inputRef.current?.focus(), 40);
    }
  };

  const respondConfirm = async (approvalId: string, approved: boolean) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.confirmations?.some((c) => c.approvalId === approvalId)
          ? {
              ...m,
              confirmations: m.confirmations.map((c) =>
                c.approvalId === approvalId
                  ? { ...c, status: approved ? 'approved' : 'skipped' }
                  : c,
              ),
            }
          : m,
      ),
    );
    try {
      if (window.desklite) {
        await window.desklite.replyConfirm(approvalId, approved);
      } else {
        await fetch('/api/agent/confirm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ approvalId, approved }),
        });
      }
    } catch {
      notify('Could not send approval response');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendTask(input);
  };

  const handleNewChat = () => {
    if (running) stopRun();
    setMessages([]);
    setInput('');
    setValidationError('');
    window.setTimeout(() => inputRef.current?.focus(), 40);
  };

  const saveDesktopSettings = async () => {
    if (!window.desklite) return;
    setSettingsSaving(true);
    setApiKeyStatus('');
    try {
      const result = await window.desklite.saveSettings({
        apiKey: apiKeyInput.trim() || undefined,
        model: modelId.trim() || 'gemini-helium',
      });
      setApiKeyInput('');
      setApiKeyVisible(false);
      setApiKeySaved(result.apiKeyConfigured);
      setModelId(result.model || 'gemini-helium');
      setApiKeyStatus('Settings saved. The API key is stored encrypted on this PC.');
    } catch (error) {
      setApiKeyStatus(error instanceof Error ? error.message : 'Could not save settings.');
    } finally {
      setSettingsSaving(false);
    }
  };

  const testDesktopSettings = async () => {
    if (!window.desklite) return;
    setApiKeyTesting(true);
    setApiKeyStatus('');
    try {
      const requestedModel = modelId.trim() || 'gemini-helium';
      const result = await window.desklite.testApiKey({ apiKey: apiKeyInput.trim() || undefined, model: requestedModel });
      setApiKeyStatus(result.model === requestedModel
        ? 'Connection successful. Gemini is ready.'
        : 'Primary model unavailable; connection succeeded with fallback ' + result.model + '.');
    } catch (error) {
      setApiKeyStatus(error instanceof Error ? error.message : 'Gemini connection failed.');
    } finally {
      setApiKeyTesting(false);
    }
  };

  const clearDesktopKey = async () => {
    if (!window.desklite) return;
    if (!window.confirm('Remove the saved Gemini API key from this PC?')) return;
    try {
      await window.desklite.clearApiKey();
      setApiKeySaved(false);
      setApiKeyInput('');
      setApiKeyStatus('Saved API key removed.');
    } catch (error) {
      setApiKeyStatus(error instanceof Error ? error.message : 'Could not remove API key.');
    }
  };

  return (
    <div className="flex flex-col h-screen w-full overflow-hidden bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Minimal single-row header — no sidebar, no tabs */}
      <header className="h-14 px-4 sm:px-6 flex items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[17px] font-bold tracking-tight text-slate-900 dark:text-slate-50 whitespace-nowrap shrink-0">DeskLite</span>
          {isDesktop && <span className="hidden sm:inline-flex text-[9px] font-semibold tracking-[0.14em] px-2 py-1 rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">LOCAL DESKTOP</span>}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isDesktop && (
            <button type="button" onClick={() => { setApiKeyStatus(''); setSettingsOpen(true); }} className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Open DeskLite settings">
              <KeyRound className="w-3.5 h-3.5" /><span className="hidden sm:inline">Settings</span>
              <span className={apiKeySaved ? "w-1.5 h-1.5 rounded-full bg-emerald-500" : "w-1.5 h-1.5 rounded-full bg-amber-500"} />
            </button>
          )}
          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleNewChat}
              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">New chat</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setDarkMode((v) => !v)}
            className="p-2 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
            aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Main chat canvas */}
      <main className="flex-1 min-h-0 flex flex-col max-w-3xl w-full mx-auto px-4 sm:px-6">
        <div className="flex-1 overflow-y-auto slim-scroll py-6 space-y-6">
          {messages.length === 0 ? (
            <div className="min-h-[60vh] flex flex-col items-center justify-center py-6">
              <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-slate-50 text-center text-balance">
                Your desktop, ready to help.
              </h1>
              <p className="mt-3 max-w-md text-sm text-center leading-relaxed text-slate-500 dark:text-slate-400">
                {isDesktop
                  ? 'Ask DeskLite to browse websites, organize files, run Windows tasks and help with everyday work. Sensitive actions always ask first.'
                  : 'Ask for help with research, browsing, files and everyday tasks.'}
              </p>
              {isDesktop && !apiKeySaved && (
                <button type="button" onClick={() => setSettingsOpen(true)} className="mt-5 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2.5 text-sm font-medium text-white">
                  <KeyRound className="w-4 h-4" /> Set up Gemini
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              {messages.map((msg) => (
                <article
                  key={msg.id}
                  className={
                    msg.role === 'user'
                      ? 'ml-auto max-w-[85%] sm:max-w-[75%] rounded-2xl rounded-tr-sm bg-blue-600 text-white px-4 py-2.5 text-[14.5px] leading-relaxed'
                      : 'rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3'
                  }
                >
                  {msg.role === 'user' ? (
                    <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                  ) : (
                    <>
                      {((msg.steps && msg.steps.length > 0) ||
                        (msg.confirmations && msg.confirmations.length > 0)) && (
                        <AgentStepList
                          steps={msg.steps ?? []}
                          confirmations={msg.confirmations ?? []}
                          onRespondConfirm={respondConfirm}
                        />
                      )}

                      {msg.streaming && !msg.content ? (
                        <div className="space-y-2 animate-pulse" aria-live="polite" aria-label="Working on your task">
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {msg.statusText || (msg.steps && msg.steps.length > 0
                              ? 'Finishing response...'
                              : 'Thinking and picking tools...')}
                          </p>
                          <div className="h-3.5 w-3/4 rounded bg-slate-200 dark:bg-slate-800" />
                          <div className="h-3.5 w-1/2 rounded bg-slate-200 dark:bg-slate-800" />
                        </div>
                      ) : msg.error ? (
                        <div className="flex items-start justify-between gap-3 text-sm text-rose-700 dark:text-rose-300">
                          <p>{msg.content}</p>
                          <button
                            type="button"
                            onClick={() => {
                              const prevUser = [...messages]
                                .slice(0, messages.indexOf(msg))
                                .reverse()
                                .find((m) => m.role === 'user');
                              if (prevUser) void sendTask(prevUser.content);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-rose-200 dark:border-rose-800 text-xs font-medium hover:bg-rose-50 dark:hover:bg-rose-950/40 whitespace-nowrap shrink-0"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Retry
                          </button>
                        </div>
                      ) : (
                        <RichText text={msg.content} />
                      )}

                      {msg.suggestedCommands && msg.suggestedCommands.length > 0 && (
                        <div className="space-y-2 pt-1">
                          {msg.suggestedCommands.map((cmd, idx) => (
                            <CommandCopyCard key={idx} item={cmd} onNotify={notify} />
                          ))}
                        </div>
                      )}

                      {msg.sources && msg.sources.length > 0 && (
                        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                            Sources
                          </div>
                          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                            {msg.sources
                              .filter((s) => isSafeHref(s.url))
                              .map((src) => (
                                <a
                                  key={src.url}
                                  href={src.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline max-w-xs truncate"
                                >
                                  <span className="truncate">{src.title || src.url}</span>
                                  <ExternalLink className="w-3 h-3 shrink-0" />
                                </a>
                              ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </article>
              ))}
            </div>
          )}
          <div ref={endRef} />
        </div>

        {/* Single unified chat box */}
        <div className="py-4 shrink-0">
          <form onSubmit={handleSubmit} className="space-y-1.5">
            <div className="flex items-end gap-2 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 shadow-xs focus-within:ring-2 focus-within:ring-blue-500 focus-within:border-blue-500">
              <label htmlFor="agent-prompt-box" className="sr-only">
                Tell DeskLite what to do
              </label>
              <textarea
                ref={inputRef}
                id="agent-prompt-box"
                rows={2}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  if (validationError) setValidationError('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (!running) void sendTask(input);
                  }
                }}
                placeholder={isDesktop ? "Ask DeskLite to work on this PC..." : "Type your message..."}
                className="flex-1 resize-none bg-transparent px-2.5 py-1.5 text-[14.5px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none max-h-40"
              />
              {running ? (
                <button
                  type="button"
                  onClick={stopRun}
                  className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 transition-opacity shrink-0"
                  aria-label="Stop running task"
                >
                  <Square className="w-4 h-4 fill-current" />
                </button>
              ) : (
                <button
                  type="submit"
                  className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-blue-600 hover:bg-blue-700 text-white transition-colors shrink-0"
                  aria-label="Send task"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
              )}
            </div>
            <div className="flex items-center justify-between gap-2 px-1 text-[11.5px] text-slate-500 dark:text-slate-400">
              <span className="text-rose-600 dark:text-rose-400">
                {validationError}
              </span>
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap shrink-0">
                <input
                  type="checkbox"
                  checked={askFirst}
                  onChange={(e) => setAskFirst(e.target.checked)}
                  className="accent-blue-600"
                />
                <span>{isDesktop ? 'Ask before routine actions too' : 'Ask before acting'}</span>
              </label>
            </div>
          </form>
        </div>
      </main>

      {settingsOpen && isDesktop && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-950/55 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="DeskLite settings" onMouseDown={(event) => { if (event.target === event.currentTarget) setSettingsOpen(false); }}>
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">DeskLite Settings</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Configure Gemini for your local desktop assistant.</p>
              </div>
              <button type="button" onClick={() => setSettingsOpen(false)} className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Close settings"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-5 space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="desklite-api-key" className="text-xs font-semibold text-slate-700 dark:text-slate-300">Gemini API key</label>
                <div className="flex gap-2">
                  <input id="desklite-api-key" type={apiKeyVisible ? 'text' : 'password'} value={apiKeyInput} onChange={(event) => setApiKeyInput(event.target.value)} autoComplete="off" spellCheck={false} placeholder={apiKeySaved ? '••••••••••••••••  Saved on this PC — enter a new key to replace' : 'Paste your Gemini API key'} className="min-w-0 flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20" />
                  <button type="button" onClick={() => setApiKeyVisible((value) => !value)} className="px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300" aria-label={apiKeyVisible ? 'Hide API key' : 'Show API key'}>
                    {apiKeyVisible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">{apiKeySaved ? 'Your API key is encrypted on this PC and hidden. It is never sent back to the screen.' : 'Your key is stored encrypted with Windows protected storage after you save it.'}</p>
                <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline">
                  Create a Gemini API key <ExternalLink className="w-3 h-3" />
                </a>
                <a href="https://aistudio.google.com/rate-limit" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400 hover:underline">
                  Check Gemini quota and rate limits <ExternalLink className="w-3 h-3" />
                </a>
                {!secureStorageAvailable && <p className="text-xs text-rose-600 dark:text-rose-400">Protected key storage is unavailable. DeskLite will not save the key in plain text.</p>}
              </div>
              <div className="space-y-1.5">
                <label htmlFor="desklite-model" className="text-xs font-semibold text-slate-700 dark:text-slate-300">Gemini model ID</label>
                <input id="desklite-model" value={modelId} onChange={(event) => setModelId(event.target.value)} placeholder="gemini-helium" className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm font-mono outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20" />
                <p className="text-[11px] text-slate-500 dark:text-slate-400">DeskLite checks your API key's live Gemini model list and automatically tries every compatible text/agent model in order when one hits quota, rate limits, or is unavailable. Image-only, audio-only, TTS and Live-only models are skipped. Project-wide daily quota and billing limits still apply.</p>
              </div>
              {apiKeyStatus && <p role="status" className="text-xs rounded-lg bg-slate-50 dark:bg-slate-800 px-3 py-2 text-slate-700 dark:text-slate-300">{apiKeyStatus}</p>}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2">
                  {apiKeySaved && <button type="button" onClick={() => void clearDesktopKey()} className="text-xs font-medium text-rose-600 hover:text-rose-700 dark:text-rose-400">Remove saved key</button>}
                  <button type="button" onClick={() => void testDesktopSettings()} disabled={apiKeyTesting || (!apiKeySaved && !apiKeyInput.trim())} className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40">{apiKeyTesting ? 'Testing…' : 'Test connection'}</button>
                </div>
                <button type="button" onClick={() => void saveDesktopSettings()} disabled={settingsSaving || (!apiKeySaved && !apiKeyInput.trim()) || !secureStorageAvailable} className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white disabled:opacity-40">{settingsSaving ? 'Saving…' : 'Save settings'}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
