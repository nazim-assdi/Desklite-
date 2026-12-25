export type TargetOS = 'windows' | 'macos' | 'linux';

export interface CitationSource {
  url: string;
  title?: string;
}

export interface AgentStep {
  id: string;
  tool: 'browser' | 'terminal' | 'files';
  label: string;
  status: 'running' | 'done' | 'error';
  detail?: string;
  output?: string;
  screenshotUrl?: string;
  imageDataUrl?: string;
}

export interface PendingConfirmation {
  approvalId: string;
  tool: 'browser' | 'terminal' | 'files';
  label: string;
  detail: string;
  status: 'pending' | 'approved' | 'skipped';
}

export interface SuggestedCommand {
  title: string;
  command: string;
  os: TargetOS;
  risk: 'safe' | 'caution';
  explanation: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  steps?: AgentStep[];
  confirmations?: PendingConfirmation[];
  sources?: CitationSource[];
  suggestedCommands?: SuggestedCommand[];
  error?: boolean;
  streaming?: boolean;
  statusText?: string;
}

export interface FileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size: number;
  updatedAt: string;
}

export interface SystemSnapshot {
  platform: string;
  arch: string;
  nodeVersion: string;
  hostname: string;
  cpuCount: number;
  totalMemoryMB: number;
  freeMemoryMB: number;
  uptimeSeconds: number;
  sandboxDirName: string;
}
