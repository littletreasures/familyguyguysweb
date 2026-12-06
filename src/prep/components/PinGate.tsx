import React, { useId, useState } from 'react';
import { Eye, EyeOff, Lock } from 'lucide-react';
import { PrepApiError, verifyHostPin } from '../lib/prepApi';

export interface PinGateProps {
  title?: string;
  description?: string;
  onUnlock: (pin: string) => void;
}

export function PinGate({
  title = 'Host Dashboard Locked',
  description = 'Enter the shared Family Guy Guys host PIN to manage episodes, toggle cues, and export show notes.',
  onUnlock,
}: PinGateProps) {
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();

  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [checking, setChecking] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = pin.trim();
    if (!trimmed) {
      setErrorMsg('Please enter the shared host PIN.');
      return;
    }

    setChecking(true);
    setErrorMsg('');
    try {
      const ok = await verifyHostPin(trimmed);
      if (ok) {
        onUnlock(trimmed);
      } else {
        setErrorMsg('Incorrect PIN. Check with Jason, Collin, or Tyler.');
      }
    } catch (err) {
      if (err instanceof PrepApiError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg('Unable to verify PIN right now. Please try again.');
      }
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="prep-shell prep-shell--narrow">
      <section className="prep-card">
        <span className="prep-eyebrow">FGG Prep · Host Access</span>
        <h1 className="prep-section-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <Lock size={24} aria-hidden="true" />
          <span>{title}</span>
        </h1>
        <p className="prep-muted" style={{ marginTop: '0.5rem', marginBottom: '1.1rem' }}>
          {description}
        </p>

        <form onSubmit={handleSubmit} noValidate>
          <div className="prep-form-group">
            <label htmlFor={inputId} className="prep-label">
              Shared Host PIN
            </label>
            <span id={hintId} className="prep-hint">
              Saved locally in your browser once unlocked.
            </span>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'stretch' }}>
              <input
                id={inputId}
                name="host_pin"
                type={showPin ? 'text' : 'password'}
                inputMode="numeric"
                autoComplete="current-password"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                className="prep-input"
                value={pin}
                onChange={(e) => {
                  setPin(e.target.value);
                  if (errorMsg) setErrorMsg('');
                }}
                aria-describedby={errorMsg ? `${hintId} ${errorId}` : hintId}
                aria-invalid={errorMsg ? 'true' : 'false'}
                required
              />
              <button
                type="button"
                className="prep-btn prep-btn--secondary"
                onClick={() => setShowPin((prev) => !prev)}
                aria-pressed={showPin}
                aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
              >
                {showPin ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div id={errorId} className="prep-alert prep-alert--error" role="alert" style={{ marginBottom: '1rem' }}>
              {errorMsg}
            </div>
          )}

          <button type="submit" className="prep-btn prep-btn--primary" disabled={checking}>
            {checking ? 'Checking PIN…' : 'Unlock Host Controls'}
          </button>
        </form>
      </section>
    </div>
  );
}
