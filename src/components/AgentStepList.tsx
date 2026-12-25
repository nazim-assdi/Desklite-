import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Globe,
  Loader2,
  Terminal,
  X,
} from 'lucide-react';
import type { AgentStep, PendingConfirmation } from '../utils/types';

interface AgentStepListProps {
  steps: AgentStep[];
  confirmations?: PendingConfirmation[];
  onRespondConfirm?: (approvalId: string, approved: boolean) => void;
}

export function AgentStepList({
  steps,
  confirmations = [],
  onRespondConfirm,
}: AgentStepListProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  if (steps.length === 0 && confirmations.length === 0) return null;

  return (
    <>
      <div className="space-y-2.5 pb-3 border-b border-slate-100 dark:border-slate-800">
        {steps.map((step) => {
          const isOpen = Boolean(expanded[step.id]);
          const hasOutput = Boolean(step.output?.trim());
          const Icon =
            step.tool === 'browser'
              ? Globe
              : step.tool === 'terminal'
                ? Terminal
                : FolderOpen;

          const statusLabel =
            step.status === 'running'
              ? 'Running'
              : step.status === 'done'
                ? 'Done'
                : step.status === 'error'
                  ? 'Needs attention'
                  : 'Skipped';
          const statusColor =
            step.status === 'running'
              ? 'text-blue-600 dark:text-blue-400'
              : step.status === 'done'
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-rose-700 dark:text-rose-400';

          return (
            <div key={step.id} className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    hasOutput &&
                    setExpanded((prev) => ({ ...prev, [step.id]: !prev[step.id] }))
                  }
                  disabled={!hasOutput}
                  className={`flex items-center gap-2 min-w-0 text-left ${
                    hasOutput ? 'hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer' : 'cursor-default'
                  }`}
                >
                  {step.status === 'running' ? (
                    <Loader2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 animate-spin shrink-0" />
                  ) : (
                    <Icon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  )}
                  <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                    {step.label}
                  </span>
                  {hasOutput && (
                    <span className="text-slate-400 shrink-0">
                      {isOpen ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </span>
                  )}
                </button>
                <div className="flex items-center gap-1.5 shrink-0 tabular-nums text-[11.5px]">
                  {step.detail && (
                    <span className="text-slate-500 dark:text-slate-400 hidden sm:inline truncate max-w-[200px]">
                      {step.detail}
                    </span>
                  )}
                  <span className={`font-medium ${statusColor}`}>{statusLabel}</span>
                </div>
              </div>

              {isOpen && hasOutput && (
                <pre className="ml-5 p-2.5 rounded-lg bg-slate-950 text-slate-200 font-mono text-[12px] leading-relaxed overflow-x-auto slim-scroll whitespace-pre-wrap break-words max-h-56 overflow-y-auto">
                  {step.output}
                </pre>
              )}

              {step.screenshotUrl && (
                <div className="ml-5">
                  <button
                    type="button"
                    onClick={() => setLightboxUrl(step.screenshotUrl ?? null)}
                    className="block rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 hover:border-blue-400 dark:hover:border-blue-500 max-w-md w-full text-left"
                    aria-label={`Expand screenshot for ${step.label}`}
                  >
                    <img
                      src={step.screenshotUrl}
                      alt={`Browser view: ${step.label}`}
                      className="w-full h-auto block bg-slate-100 dark:bg-slate-800"
                    />
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {confirmations.map((c) => (
          <div
            key={c.approvalId}
            className="rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/35 p-3 space-y-2"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-50">
                  Permission needed: {c.label}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400 break-words">
                  {c.detail}
                </div>
              </div>
              {c.status !== 'pending' && (
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
                  {c.status === 'approved' ? 'Approved' : 'Skipped'}
                </span>
              )}
            </div>
            {c.status === 'pending' && onRespondConfirm && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onRespondConfirm(c.approvalId, true)}
                  className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium transition-colors whitespace-nowrap"
                >
                  Approve
                </button>
                <button
                  type="button"
                  onClick={() => onRespondConfirm(c.approvalId, false)}
                  className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium transition-colors whitespace-nowrap"
                >
                  Skip
                </button>
              </div>
            )}
          </div>
        ))}
      </div>

      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Expanded browser screenshot"
          onClick={() => setLightboxUrl(null)}
        >
          <div
            className="relative max-w-5xl w-full rounded-xl overflow-hidden bg-white dark:bg-slate-900 border border-slate-700 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              aria-label="Close screenshot preview"
              className="absolute top-3 right-3 p-1.5 rounded-full bg-slate-900/80 text-white hover:bg-slate-900"
            >
              <X className="w-4 h-4" />
            </button>
            <img
              src={lightboxUrl}
              alt="Expanded live browser screenshot"
              className="w-full h-auto max-h-[85vh] object-contain"
            />
          </div>
        </div>
      )}
    </>
  );
}
