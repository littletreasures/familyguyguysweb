import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, AlertCircle } from 'lucide-react';
import { copyTextToClipboard, dedupeScreenReaderMessage } from '../lib/clipboard';

export interface CopyActionButtonProps {
  label: string;
  getText: () => string;
  variant?: 'primary' | 'secondary' | 'teal';
  size?: 'default' | 'sm';
  ariaLabel?: string;
}

export function CopyActionButton({
  label,
  getText,
  variant = 'secondary',
  size = 'sm',
  ariaLabel,
}: CopyActionButtonProps) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [liveText, setLiveText] = useState('');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  async function handleCopy() {
    const text = getText();
    if (!text) return;

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }

    const ok = await copyTextToClipboard(text);
    const nextState = ok ? 'copied' : 'failed';
    const msg = dedupeScreenReaderMessage(ok ? 'Copied' : 'Copy failed');
    setStatus(nextState);
    setLiveText(msg);

    timerRef.current = window.setTimeout(() => {
      setStatus('idle');
      setLiveText('');
    }, 2200);
  }

  const variantCls =
    variant === 'primary'
      ? 'prep-btn--primary'
      : variant === 'teal'
        ? 'prep-btn--teal'
        : 'prep-btn--secondary';
  const sizeCls = size === 'sm' ? 'prep-btn--sm' : '';

  return (
    <span className="prep-copy-wrap">
      <button
        type="button"
        className={`prep-btn ${variantCls} ${sizeCls}`.trim()}
        onClick={handleCopy}
        aria-label={ariaLabel}
      >
        {status === 'copied' ? (
          <Check size={15} aria-hidden="true" />
        ) : status === 'failed' ? (
          <AlertCircle size={15} aria-hidden="true" />
        ) : (
          <Copy size={15} aria-hidden="true" />
        )}
        <span>{label}</span>
      </button>
      <span
        className={`prep-copy-status ${status !== 'idle' ? 'is-visible' : ''} ${status === 'failed' ? 'is-error' : ''}`.trim()}
        role="status"
      >
        {liveText}
      </span>
    </span>
  );
}
