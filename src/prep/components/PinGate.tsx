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
  description = 'Enter the shared Family Guy Guys host passphrase/PIN to manage episodes, toggle cues, and export show notes.',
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
      setErrorMsg('Please enter the shared host passphrase/PIN.');
      return;
    }

    setChecking(true);
    setErrorMsg('');
    try {
      const result = await verifyHostPin(trimmed);
      if (result.ok) {
        if (!result.sessionToken) {
          setErrorMsg(
            'Host session tokens are not enabled yet in Supabase. Run the latest src/scripts/create_fgg_prep.sql migration.'
          );
          return;
        }
        onUnlock(result.sessionToken);
      } else if (result.reason === 'not_configured') {
        setErrorMsg(
          'Host passphrase is not configured yet in Supabase (prep_settings). See create_fgg_prep.sql.'
        );
      } else if (result.reason === 'locked') {
        const until = result.lockedUntil ? new Date(result.lockedUntil) : null;
        const formatted =
          until && !Number.isNaN(until.getTime())
            ? until.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
            : null;
        setErrorMsg(
          formatted
            ? `Too many failed attempts. Locked until ${formatted}.`
            : 'Too many failed attempts. Temporarily locked for 15 minutes.'
        );
      } else {
        const remaining =
          typeof result.attemptsRemaining === 'number'
            ? ` ${result.attemptsRemaining} ${result.attemptsRemaining === 1 ? 'attempt' : 'attempts'} remaining before temporary lockout.`
            : '';
        setErrorMsg(`Incorrect passphrase.${remaining}`);
      }
    } catch (err) {
      if (err instanceof PrepApiError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg('Unable to verify passphrase right now. Please try again.');
      }
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="prep-shell prep-shell--narrow">
      <section className="prep-card">
        <span className="prep-eyebrow">FGG Prep · Host Access</span>
        <h1
          className="prep-section-title"
          style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}
        >
          <Lock size={24} aria-hidden="true" />
          <span>{title}</span>
        </h1>
        <p className="prep-muted" style={{ marginTop: '0.5rem', marginBottom: '1.1rem' }}>
          {description}
        </p>

        <form onSubmit={handleSubmit} noValidate>
          <div className="prep-form-group">
            <label htmlFor={inputId} className="prep-label">
              Shared Host Passphrase / PIN
            </label>
            <span id={hintId} className="prep-hint">
              Session token saved locally in your browser (expires after 7 days).
            </span>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'stretch' }}>
              <input
                id={inputId}
                name="host_pin"
                type={showPin ? 'text' : 'password'}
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
                aria-label={showPin ? 'Hide passphrase' : 'Show passphrase'}
              >
                {showPin ? (
                  <EyeOff size={18} aria-hidden="true" />
                ) : (
                  <Eye size={18} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div
              id={errorId}
              className="prep-alert prep-alert--error"
              role="alert"
              style={{ marginBottom: '1rem' }}
            >
              {errorMsg}
            </div>
          )}

          <button type="submit" className="prep-btn prep-btn--primary" disabled={checking}>
            {checking ? 'Checking Passphrase…' : 'Unlock Host Controls'}
          </button>
        </form>
      </section>
    </div>
  );
}
