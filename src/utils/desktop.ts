import type { AgentStep, CitationSource, PendingConfirmation, SuggestedCommand } from './types';

export interface DesktopSettings {
  apiKeyConfigured: boolean;
  model: string;
  secureStorageAvailable: boolean;
  platform: string;
}

export type DesktopEvent =
  | { type: 'step'; step: AgentStep }
  | { type: 'confirm'; confirmation: Omit<PendingConfirmation, 'status'> & { status?: PendingConfirmation['status'] } }
  | { type: 'reply'; content: string; sources?: CitationSource[]; suggestedCommands?: SuggestedCommand[] }
  | { type: 'delta'; content: string }
  | { type: 'fallback'; message: string; fromModel: string; toModel: string }
  | { type: 'error'; message: string }
  | { type: 'done' };

export interface DeskLiteDesktopApi {
  getSettings(): Promise<DesktopSettings>;
  saveSettings(payload: { apiKey?: string; model?: string }): Promise<{ apiKeyConfigured: boolean; model: string }>;
  clearApiKey(): Promise<{ apiKeyConfigured: boolean }>;
  testApiKey(payload: { apiKey?: string; model?: string }): Promise<{ ok: boolean; model: string }>;
  sendTask(payload: { prompt: string; targetOs: string; history: Array<{ role: string; content: string }>; askFirst: boolean }): Promise<{ started: boolean }>;
  stopTask(): Promise<{ ok: boolean }>;
  replyConfirm(approvalId: string, approved: boolean): Promise<{ ok: boolean }>;
  onEvent(handler: (event: DesktopEvent) => void): () => void;
}

declare global {
  interface Window {
    desklite?: DeskLiteDesktopApi;
  }
}
