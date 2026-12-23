'use client';

import { useEffect, useState } from 'react';

interface CopyButtonProps {
  text: string;
  /** What a screen reader hears: which command this button copies */
  label: string;
  copy: string;
  copied: string;
}

export function CopyButton({ text, label, copy, copied }: CopyButtonProps) {
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1800);
    return () => clearTimeout(timer);
  }, [done]);

  return (
    <button
      type="button"
      className="copy"
      data-done={done || undefined}
      aria-label={label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => setDone(true));
      }}
    >
      <span aria-live="polite">{done ? copied : copy}</span>
    </button>
  );
}
