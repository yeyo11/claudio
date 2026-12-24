'use client';

import { useEffect, useState } from 'react';

interface CopyButtonProps {
  text: string;
  /** What a screen reader hears: what this button copies */
  label: string;
  copy: string;
  copied: string;
  /** What the button says when neither way of copying worked */
  failed: string;
}

/**
 * The way to copy that needs no permission and no secure origin: a selected, hidden textarea and
 * the old copy command. The site may be read over plain http (a preview on the LAN), where
 * navigator.clipboard is missing.
 */
function copyBySelection(text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.inset = '0 auto auto 0';
  area.style.opacity = '0';
  document.body.append(area);
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  area.select();
  let done = false;
  try {
    done = document.execCommand('copy');
  } catch {
    done = false;
  }
  area.remove();
  focused?.focus();
  return done;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // refused (no permission, not a secure origin): the selection may still work
  }
  return copyBySelection(text);
}

/** Copies a command or a block of code; the word turns into "Copied", or says it could not, for a moment */
export function CopyButton({ text, label, copy, copied, failed }: CopyButtonProps) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');

  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), state === 'failed' ? 3200 : 1800);
    return () => clearTimeout(timer);
  }, [state]);

  return (
    <button
      type="button"
      className="copy"
      data-done={state === 'done' || undefined}
      data-failed={state === 'failed' || undefined}
      aria-label={label}
      onClick={() => {
        void copyText(text).then((ok) => setState(ok ? 'done' : 'failed'));
      }}
    >
      {/* "Copy" and "Copied" share one cell, so the button is as wide as the longer of the two in
          either state and the command beside it never moves. The rare failure says so in its own words. */}
      {state === 'failed' ? (
        <span className="copy-label">{failed}</span>
      ) : (
        <span className="copy-label copy-stack" aria-hidden="true">
          <span data-on={state === 'idle' || undefined}>{copy}</span>
          <span data-on={state === 'done' || undefined}>{copied}</span>
        </span>
      )}
      <span className="copy-status" aria-live="polite">
        {state === 'done' ? copied : state === 'failed' ? failed : ''}
      </span>
    </button>
  );
}
