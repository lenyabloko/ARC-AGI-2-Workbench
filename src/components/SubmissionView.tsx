import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, FolderOpen } from 'lucide-react';
import { computeTaskStatus } from '../arc/engine';
import { ArcTask, SubmissionPayload, TaskAttemptState } from '../arc/types';

interface SubmissionViewProps {
  tasks: ArcTask[];
  attemptsByTaskId: Record<string, TaskAttemptState>;
  submissionPayload: SubmissionPayload;
  onOpenDriveSave: () => void;
}

export const SubmissionView: React.FC<SubmissionViewProps> = ({
  tasks,
  attemptsByTaskId,
  submissionPayload,
  onOpenDriveSave,
}) => {
  const [copied, setCopied] = useState(false);

  const formattedJson = useMemo(() => JSON.stringify(submissionPayload, null, 2), [submissionPayload]);

  const exactMatchCount = tasks.filter(
    (t) => computeTaskStatus(t, attemptsByTaskId[t.id]) === 'exact_match'
  ).length;
  const trainVerifiedCount = tasks.filter((t) => {
    const s = computeTaskStatus(t, attemptsByTaskId[t.id]);
    return s === 'exact_match' || s === 'train_verified';
  }).length;

  const handleCopy = async () => {
    await navigator.clipboard.writeText(formattedJson);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    const blob = new Blob([formattedJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'submission.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">ARC-AGI-2 pass@2 Submission</h2>
          <p className="mt-1 text-xs text-slate-600">
            Standard evaluation payload mapping every task ID to attempt_1 and attempt_2 grids.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {copied ? 'Copied JSON' : 'Copy JSON'}
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Download submission.json
          </button>
          <button
            type="button"
            onClick={onOpenDriveSave}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
          >
            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            Save in Google Drive
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Queued Tasks</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
            {tasks.length}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Train-Verified Rules</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-blue-700">
            {trainVerifiedCount}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Exact Test Matches</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-700">
            {exactMatchCount}
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <span className="text-xs font-semibold text-slate-800">submission.json Preview</span>
          <span className="font-mono text-xs tabular-nums text-slate-500">
            {formattedJson.length.toLocaleString()} bytes
          </span>
        </div>
        <pre className="max-h-[460px] overflow-auto bg-slate-900 p-4 font-mono text-xs leading-relaxed text-slate-100">
          {formattedJson}
        </pre>
      </div>
    </section>
  );
};
