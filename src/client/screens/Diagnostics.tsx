import { useState } from 'react';
import type { DiagInfo, DistinguishProbe, ExecProbe } from '../../shared/diag';
import {
  readClientContext,
  storageProbeOnce,
  type DiagCall,
  type DiagClient,
  type StorageProbe,
} from '../diag';
import { storage } from '../storage';

// TEMPORARY (task 3.4): moderator-only playtest diagnostics panel. App shows
// its button only when GET /api/diag returns 200 (moderators only).
// TODO: remove in task 3.5 or 4.x together with src/client/diag.ts.

export type DiagnosticsProps = {
  client: DiagClient;
  info: DiagInfo;
  postId: string;
  now?: () => number;
};

type Report = {
  server: DiagInfo;
  client: ReturnType<typeof readClientContext>;
  localStorage: StorageProbe;
  savedDesignRestored: boolean;
  execProbe: DiagCall<ExecProbe> | null;
  distinguishProbe: DiagCall<DistinguishProbe> | null;
};

const buttonClass =
  'min-h-11 rounded-lg border-2 border-[#1d5f99] bg-[#fffaf0] px-3 text-sm font-semibold text-[#1d5f99] disabled:opacity-60';

export function Diagnostics({ client, info, postId, now = () => Date.now() }: DiagnosticsProps) {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const openPanel = () => {
    if (report === null) {
      setReport({
        server: info,
        client: readClientContext(),
        localStorage: storageProbeOnce(now()),
        savedDesignRestored: storage.loadDesign(postId) !== null,
        execProbe: null,
        distinguishProbe: null,
      });
    }
    setOpen(true);
  };

  const run = async (kind: 'exec' | 'distinguish') => {
    setBusy(true);
    try {
      if (kind === 'exec') {
        const result = await client.execProbe();
        setReport((r) => (r ? { ...r, execProbe: result } : r));
      } else {
        const result = await client.distinguish();
        setReport((r) => (r ? { ...r, distinguishProbe: result } : r));
      }
    } finally {
      setBusy(false);
    }
  };

  const text = report ? JSON.stringify(report, null, 2) : '';

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('Copied to clipboard');
    } catch {
      setCopied('Copy failed: select the text below and copy it by hand');
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        className={`fixed right-2 bottom-2 z-10 ${buttonClass}`}
        onClick={openPanel}
      >
        Diagnostics
      </button>
    );
  }

  return (
    <section
      aria-label="Diagnostics"
      className="fixed inset-0 z-20 flex flex-col gap-2 overflow-y-auto bg-[#fffaf0] p-3 text-[#2b2118]"
    >
      <h2 className="text-lg font-bold">Diagnostics (temporary, moderators only)</h2>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void run('exec')}>
          Run Redis exec probe
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={busy}
          onClick={() => void run('distinguish')}
        >
          Run sticky comment test
        </button>
        <button type="button" className={buttonClass} onClick={() => void copy()}>
          Copy JSON
        </button>
        <button type="button" className={buttonClass} onClick={() => setOpen(false)}>
          Close
        </button>
      </div>
      <p className="text-sm">
        The sticky test posts one comment as the app on this post, stickies it,
        then deletes it.
      </p>
      {copied === null ? null : (
        <p role="status" className="text-sm">
          {copied}
        </p>
      )}
      <pre className="text-sm break-all whitespace-pre-wrap">{text}</pre>
    </section>
  );
}
