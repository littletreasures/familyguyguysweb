import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { EyeOff, LayoutDashboard, Lock, Plus, Send, Trash2 } from 'lucide-react';
import { computeHostCounts, findSubmitWarnings, isClipActive } from '../lib/overlaps';
import { PrepApiError, createPrepClip, deletePrepClip, setPrepClipStatus } from '../lib/prepApi';
import { CORE_HOSTS, GLOSSARY_TAGS, type PrepClip, type PrepEpisode } from '../lib/types';
import { formatTimestamp, parseTimestampToSec } from '../lib/vtt';
import { CopyActionButton } from './CopyActionButton';
import { VttSearchBox, type SelectedTranscriptCue } from './VttSearchBox';

export interface PrepSubmitViewProps {
  episode: PrepEpisode;
  clips: PrepClip[];
  isGuestMode: boolean;
  hostPin: string | null;
  onClipCreated: (clip: PrepClip) => void;
  onClipUpdated: (clip: PrepClip) => void;
  onClipDeleted: (clipId: string) => void;
  onNavigate: (path: string) => void;
}

function getHostClass(name: string): string {
  const lower = name.trim().toLowerCase();
  if (lower === 'jason') return 'jason';
  if (lower === 'collin') return 'collin';
  if (lower === 'tyler') return 'tyler';
  return 'guest';
}

function formatRecordingAt(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function PrepSubmitView({
  episode,
  clips,
  isGuestMode,
  hostPin,
  onClipCreated,
  onClipUpdated,
  onClipDeleted,
  onNavigate,
}: PrepSubmitViewProps) {
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const submitterStorageKey = `fgg-prep:submitter:${episode.code.toLowerCase()}`;
  const guestNameStorageKey = `fgg-prep:guest-name:${episode.code.toLowerCase()}`;

  const [savedGuestName, setSavedGuestName] = useState<string>(() => {
    if (episode.guest_name?.trim()) return episode.guest_name.trim();
    try {
      return localStorage.getItem(guestNameStorageKey) || '';
    } catch {
      return '';
    }
  });
  const [guestPromptInput, setGuestPromptInput] = useState(savedGuestName);

  const [submitter, setSubmitter] = useState<string>(() => {
    if (isGuestMode) {
      return episode.guest_name?.trim() || savedGuestName || 'Guest';
    }
    try {
      return localStorage.getItem(submitterStorageKey) || 'Jason';
    } catch {
      return 'Jason';
    }
  });

  const [timestampInput, setTimestampInput] = useState('');
  const [clipTitle, setClipTitle] = useState('');
  const [contextNote, setContextNote] = useState('');
  const [glossaryTag, setGlossaryTag] = useState<string>('General');
  const [hideTag, setHideTag] = useState(false);
  const [isBackup, setIsBackup] = useState(false);
  const [feedFilter, setFeedFilter] = useState<'mine' | 'all'>('mine');

  const [submitting, setSubmitting] = useState(false);
  const [awaitingWarningConfirm, setAwaitingWarningConfirm] = useState(false);
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');

  const composerHeadingId = useId();

  const submitterOptions = useMemo(() => {
    const opts: string[] = [...CORE_HOSTS];
    if (episode.guest_name?.trim()) {
      opts.push(episode.guest_name.trim());
    } else if (isGuestMode && savedGuestName.trim()) {
      opts.push(savedGuestName.trim());
    }
    return opts;
  }, [episode.guest_name, isGuestMode, savedGuestName]);

  const activeSubmitter = isGuestMode
    ? episode.guest_name?.trim() || savedGuestName.trim()
    : submitter;

  const hostCounts = useMemo(
    () => computeHostCounts(clips, episode.guest_name || (isGuestMode ? savedGuestName : null)),
    [clips, episode.guest_name, isGuestMode, savedGuestName]
  );

  const myClipsCount = useMemo(() => {
    if (!activeSubmitter) return 0;
    const target = activeSubmitter.toLowerCase();
    return clips.filter((c) => c.submitter_name.trim().toLowerCase() === target).length;
  }, [clips, activeSubmitter]);

  const visibleClips = useMemo(() => {
    const sorted = [...clips].sort((a, b) => a.timestamp_sec - b.timestamp_sec);
    if (feedFilter === 'all' || !activeSubmitter) return sorted;
    const target = activeSubmitter.toLowerCase();
    return sorted.filter((c) => c.submitter_name.trim().toLowerCase() === target);
  }, [clips, feedFilter, activeSubmitter]);

  const parsedSec = useMemo(() => parseTimestampToSec(timestampInput), [timestampInput]);

  const submitWarnings = useMemo(() => {
    if (parsedSec === null || !activeSubmitter) {
      return { sameHostDuplicates: [], activeConflictsForBackup: [] };
    }
    return findSubmitWarnings(clips, {
      submitter_name: activeSubmitter,
      timestamp_sec: parsedSec,
      is_backup: isBackup,
    });
  }, [clips, activeSubmitter, parsedSec, isBackup]);

  const hasSubmitWarnings =
    submitWarnings.sameHostDuplicates.length > 0 ||
    submitWarnings.activeConflictsForBackup.length > 0;

  useEffect(() => {
    setAwaitingWarningConfirm(false);
  }, [timestampInput, activeSubmitter, isBackup]);

  function handleSelectSubmitter(name: string) {
    setSubmitter(name);
    try {
      localStorage.setItem(submitterStorageKey, name);
    } catch {
      // ignore storage failure
    }
  }

  function handleSaveGuestName(e: React.FormEvent) {
    e.preventDefault();
    const clean = guestPromptInput.trim();
    if (!clean) return;
    setSavedGuestName(clean);
    setSubmitter(clean);
    try {
      localStorage.setItem(guestNameStorageKey, clean);
    } catch {
      // ignore storage failure
    }
  }

  function handleSelectTranscriptCue(cue: SelectedTranscriptCue) {
    setTimestampInput(cue.timestampDisplay);
    setClipTitle(cue.suggestedTitle);
    if (!contextNote.trim() && cue.matchedLine && cue.matchedLine !== cue.suggestedTitle) {
      setContextNote(cue.matchedLine);
    }
    setFormError('');
    setFormSuccess('');
    titleInputRef.current?.focus();
  }

  async function performSubmitClip() {
    if (!activeSubmitter) {
      setFormError('Please enter your name first.');
      return;
    }

    const sec = parseTimestampToSec(timestampInput);
    if (sec === null) {
      setFormError('Enter a valid timestamp like 03:18 or 14:05.');
      return;
    }

    const cleanTitle = clipTitle.trim();
    if (!cleanTitle) {
      setFormError('Please add a short label/title for this clip.');
      return;
    }

    const formattedTime = formatTimestamp(sec);

    setSubmitting(true);
    try {
      const created = await createPrepClip({
        episode_id: episode.id,
        submitter_name: activeSubmitter,
        timestamp_sec: sec,
        timestamp_display: formattedTime,
        title: cleanTitle,
        context_note: contextNote.trim(),
        glossary_tag: glossaryTag,
        hide_tag_from_others: hideTag,
        is_active: !isBackup,
        is_backup: isBackup,
      });
      onClipCreated(created);
      setTimestampInput('');
      setClipTitle('');
      setContextNote('');
      setHideTag(false);
      setIsBackup(false);
      setAwaitingWarningConfirm(false);
      setFormSuccess(`Added ${formattedTime} "${created.title}" for ${activeSubmitter}.`);
    } catch (err) {
      setFormError(err instanceof PrepApiError ? err.message : 'Failed to save clip.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitClip(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    setFormSuccess('');

    if (!activeSubmitter) {
      setFormError('Please enter your name first.');
      return;
    }

    const sec = parseTimestampToSec(timestampInput);
    if (sec === null) {
      setFormError('Enter a valid timestamp like 03:18 or 14:05.');
      return;
    }

    const cleanTitle = clipTitle.trim();
    if (!cleanTitle) {
      setFormError('Please add a short label/title for this clip.');
      return;
    }

    if (hasSubmitWarnings && !awaitingWarningConfirm) {
      setAwaitingWarningConfirm(true);
      return;
    }

    await performSubmitClip();
  }

  async function handleHostToggleBackup(clip: PrepClip) {
    if (!hostPin) return;
    const currentlyActive = isClipActive(clip);
    try {
      const updated = await setPrepClipStatus(hostPin, clip.id, !currentlyActive, currentlyActive);
      onClipUpdated(updated);
    } catch (err) {
      setFormError(err instanceof PrepApiError ? err.message : 'Could not update clip status.');
    }
  }

  async function handleHostDeleteClip(clip: PrepClip) {
    if (!hostPin) return;
    try {
      await deletePrepClip(hostPin, clip.id);
      onClipDeleted(clip.id);
    } catch (err) {
      setFormError(err instanceof PrepApiError ? err.message : 'Could not delete clip.');
    }
  }

  const recordingDisplay = formatRecordingAt(episode.recording_at);

  return (
    <div className="prep-shell">
      {/* Episode Header */}
      <header className="prep-card">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '0.85rem',
          }}
        >
          <div>
            <span className="prep-eyebrow">FGG Prep · Episode Submission</span>
            <h1 className="prep-page-title">
              {episode.code} — {episode.title}
            </h1>
            <p className="prep-muted" style={{ marginTop: '0.4rem' }}>
              {[
                episode.air_date ? `Aired ${episode.air_date}` : null,
                episode.writers ? `Writers: ${episode.writers}` : null,
                recordingDisplay ? `Recording: ${recordingDisplay}` : null,
                episode.guest_name ? `Guest: ${episode.guest_name}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>

          {!isGuestMode && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
              <button
                type="button"
                className="prep-btn prep-btn--teal prep-btn--sm"
                onClick={() => onNavigate(`/prep/${episode.code.toLowerCase()}/dashboard`)}
              >
                <LayoutDashboard size={15} aria-hidden="true" />
                <span>Host Dashboard</span>
              </button>
              <CopyActionButton
                label="Guest Link"
                getText={() =>
                  `${window.location.origin}/prep/${episode.code.toLowerCase()}?guest=1`
                }
                variant="secondary"
                size="sm"
              />
            </div>
          )}
        </div>

        {/* Submission Progress Tally (never exposes hidden tags) */}
        <div
          style={{
            marginTop: '1rem',
            paddingTop: '0.85rem',
            borderTop: '2px dashed #d4d4d0',
            display: 'flex',
            flexWrap: 'wrap',
            gap: '0.45rem',
            alignItems: 'center',
          }}
          aria-label="Submission count per person"
        >
          <span
            style={{
              fontSize: '0.78rem',
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.06em',
            }}
          >
            Clips Submitted:
          </span>
          {hostCounts.hosts.map((h) => (
            <span key={h.name} className={`prep-host-pill prep-host-${getHostClass(h.name)}`}>
              {h.name}: {h.total}
            </span>
          ))}
        </div>
      </header>

      {/* Guest Instructions Banner */}
      {isGuestMode && (
        <section className="prep-card prep-card--blue" aria-label="Guest instructions">
          <span className="prep-eyebrow">Welcome to Family Guy Guys</span>
          <p style={{ fontWeight: 700, fontSize: '1.05rem', lineHeight: 1.45, margin: 0 }}>
            Pick 3–4 funny moments—search the transcript below to grab timestamps automatically, and
            add a quick note if you want!
          </p>
        </section>
      )}

      {/* Step 1: Submitter Picker or Guest Name Prompt */}
      {isGuestMode ? (
        !activeSubmitter ? (
          <section className="prep-card">
            <span className="prep-eyebrow">Step 1 · Your Name</span>
            <h2 className="prep-section-title" style={{ marginBottom: '0.75rem' }}>
              Who&apos;s Joining Us?
            </h2>
            <form
              onSubmit={handleSaveGuestName}
              style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}
            >
              <label htmlFor="prep-guest-name-input" className="prep-visually-hidden">
                Your Name
              </label>
              <input
                id="prep-guest-name-input"
                type="text"
                className="prep-input"
                value={guestPromptInput}
                onChange={(e) => setGuestPromptInput(e.target.value)}
                placeholder="Enter your name"
                autoComplete="name"
                maxLength={60}
                required
                style={{ flex: '1 1 200px' }}
              />
              <button type="submit" className="prep-btn prep-btn--primary">
                Continue
              </button>
            </form>
          </section>
        ) : (
          <section className="prep-card prep-card--newsprint" style={{ padding: '0.9rem 1.15rem' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.6rem',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span className="prep-host-pill prep-host-guest">{activeSubmitter}</span>
                <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>
                  {myClipsCount} {myClipsCount === 1 ? 'clip' : 'clips'} submitted (goal: 3–4)
                </span>
              </div>
              {!episode.guest_name && (
                <button
                  type="button"
                  className="prep-btn prep-btn--secondary prep-btn--sm"
                  onClick={() => {
                    setGuestPromptInput(savedGuestName);
                    setSavedGuestName('');
                  }}
                >
                  Change Name
                </button>
              )}
            </div>
          </section>
        )
      ) : (
        <section className="prep-card" aria-label="Choose who is submitting">
          <span className="prep-eyebrow">Step 1 · Who Are You?</span>
          <div className="prep-submitter-grid" role="group" aria-label="Submitter picker">
            {submitterOptions.map((name) => {
              const count =
                hostCounts.hosts.find((h) => h.name.toLowerCase() === name.toLowerCase())?.total ||
                0;
              const selected = activeSubmitter.toLowerCase() === name.toLowerCase();
              return (
                <button
                  key={name}
                  type="button"
                  className={`prep-submitter-btn is-${getHostClass(name)}`}
                  aria-pressed={selected}
                  onClick={() => handleSelectSubmitter(name)}
                >
                  <span>{name}</span>
                  <span className="prep-submitter-count">{count} submitted</span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Step 2: VTT Transcript Search */}
      <VttSearchBox vttRaw={episode.vtt_raw} onSelectCue={handleSelectTranscriptCue} />

      {/* Step 3: Clip Card Composer */}
      {episode.status !== 'open' ? (
        <section className="prep-card" aria-label="Submissions closed">
          <span className="prep-eyebrow">Step 3 · Submissions Closed</span>
          <div className="prep-alert prep-alert--info" role="status">
            Submissions are closed for this episode (status: <strong>{episode.status}</strong>). You
            can still search the transcript and browse submitted clips below.
          </div>
        </section>
      ) : (
        (!isGuestMode || activeSubmitter) && (
          <section className="prep-card" aria-labelledby={composerHeadingId}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '0.5rem',
                marginBottom: '0.85rem',
              }}
            >
              <div>
                <span className="prep-eyebrow">Step 3 · Add Your Moment</span>
                <h2 id={composerHeadingId} className="prep-section-title">
                  Submit Clip for {activeSubmitter}
                </h2>
              </div>
              <span className="prep-tag-chip">
                {myClipsCount >= 4
                  ? `${myClipsCount} submitted — extras can be Backups!`
                  : `${myClipsCount} / 4 clips`}
              </span>
            </div>

            <form onSubmit={handleSubmitClip} noValidate>
              <div className="prep-grid-2">
                <div className="prep-form-group">
                  <label htmlFor="prep-clip-ts" className="prep-label">
                    Timestamp (MM:SS) *
                  </label>
                  <input
                    id="prep-clip-ts"
                    name="timestamp"
                    type="text"
                    inputMode="numeric"
                    className="prep-input"
                    value={timestampInput}
                    onChange={(e) => setTimestampInput(e.target.value)}
                    placeholder="03:18"
                    pattern="(\d{1,2}:)?\d{1,3}:\d{2}"
                    required
                  />
                  <div className="prep-error-msg">
                    <span role="img" aria-label="Error">
                      ❌
                    </span>{' '}
                    Enter a timestamp like 03:18.
                  </div>
                </div>

                <div className="prep-form-group">
                  <label htmlFor="prep-clip-tag" className="prep-label">
                    Glossary / Segment Tag
                  </label>
                  <select
                    id="prep-clip-tag"
                    name="glossary_tag"
                    className="prep-select"
                    value={glossaryTag}
                    onChange={(e) => setGlossaryTag(e.target.value)}
                  >
                    {GLOSSARY_TAGS.map((tag) => (
                      <option key={tag} value={tag}>
                        {tag}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="prep-form-group">
                <label htmlFor="prep-clip-title" className="prep-label">
                  Short Clip Label *
                </label>
                <input
                  ref={titleInputRef}
                  id="prep-clip-title"
                  name="title"
                  type="text"
                  className="prep-input"
                  value={clipTitle}
                  onChange={(e) => setClipTitle(e.target.value)}
                  placeholder="e.g. Cable installer bit"
                  maxLength={140}
                  required
                />
              </div>

              <div className="prep-form-group">
                <label htmlFor="prep-clip-note" className="prep-label">
                  Context Note (Optional)
                </label>
                <textarea
                  id="prep-clip-note"
                  name="context_note"
                  className="prep-textarea"
                  rows={2}
                  value={contextNote}
                  onChange={(e) => setContextNote(e.target.value)}
                  placeholder="Why it made you laugh, setup context, or callback idea…"
                  maxLength={500}
                />
              </div>

              <div className="prep-grid-2" style={{ marginBottom: '1rem' }}>
                <label className="prep-checkbox-row">
                  <input
                    type="checkbox"
                    checked={hideTag}
                    onChange={(e) => setHideTag(e.target.checked)}
                  />
                  <span>
                    <Lock
                      size={14}
                      aria-hidden="true"
                      style={{ display: 'inline', verticalAlign: '-2px', marginRight: '4px' }}
                    />
                    Hide my tag from other hosts
                  </span>
                </label>

                <label className="prep-checkbox-row">
                  <input
                    type="checkbox"
                    checked={isBackup}
                    onChange={(e) => setIsBackup(e.target.checked)}
                  />
                  <span>Mark as Backup (skip unless needed)</span>
                </label>
              </div>

              {hasSubmitWarnings && (
                <div
                  className="prep-alert prep-alert--warning"
                  role={awaitingWarningConfirm ? 'alert' : 'status'}
                  style={{
                    marginBottom: '1rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.5rem',
                  }}
                >
                  {submitWarnings.sameHostDuplicates.map((dup) => (
                    <div key={`dup-${dup.id}`}>
                      Possible duplicate: <strong>{activeSubmitter}</strong> already has a clip at{' '}
                      <strong>{formatTimestamp(dup.timestamp_sec)}</strong> (&ldquo;{dup.title}
                      &rdquo;, {isClipActive(dup) ? 'Active' : 'Backup'}).
                    </div>
                  ))}

                  {submitWarnings.activeConflictsForBackup.map((act) => (
                    <div key={`active-${act.id}`}>
                      Active clip already exists: <strong>{act.submitter_name}</strong> has an
                      Active clip at <strong>{formatTimestamp(act.timestamp_sec)}</strong> (&ldquo;
                      {act.title}&rdquo;). Active clips take precedence over backups.
                    </div>
                  ))}

                  {awaitingWarningConfirm && (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '0.5rem',
                        marginTop: '0.25rem',
                      }}
                    >
                      <button
                        type="button"
                        className="prep-btn prep-btn--primary prep-btn--sm"
                        disabled={submitting}
                        onClick={() => {
                          setFormError('');
                          performSubmitClip();
                        }}
                      >
                        {submitting ? 'Saving Clip…' : 'Yes, Submit Anyway'}
                      </button>
                      <button
                        type="button"
                        className="prep-btn prep-btn--secondary prep-btn--sm"
                        disabled={submitting}
                        onClick={() => setAwaitingWarningConfirm(false)}
                      >
                        Keep Editing
                      </button>
                    </div>
                  )}
                </div>
              )}

              {formError && (
                <div
                  className="prep-alert prep-alert--error"
                  role="alert"
                  style={{ marginBottom: '1rem' }}
                >
                  {formError}
                </div>
              )}
              {formSuccess && (
                <div
                  className="prep-alert prep-alert--success"
                  role="status"
                  style={{ marginBottom: '1rem' }}
                >
                  {formSuccess}
                </div>
              )}

              <button type="submit" className="prep-btn prep-btn--primary" disabled={submitting}>
                {submitting ? (
                  <Send size={16} aria-hidden="true" />
                ) : (
                  <Plus size={16} aria-hidden="true" />
                )}
                <span>{submitting ? 'Saving Clip…' : 'Submit Clip'}</span>
              </button>
            </form>
          </section>
        )
      )}

      {/* Submitted Clips Feed */}
      <section className="prep-card" aria-label="Submitted clips">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.65rem',
            marginBottom: '0.9rem',
          }}
        >
          <div>
            <span className="prep-eyebrow">Submitted Moments</span>
            <h2 className="prep-section-title">Episode Clip List ({clips.length})</h2>
          </div>

          <div style={{ display: 'flex', gap: '0.4rem' }}>
            <button
              type="button"
              className={`prep-btn prep-btn--sm ${feedFilter === 'mine' ? 'prep-btn--teal' : 'prep-btn--secondary'}`}
              onClick={() => setFeedFilter('mine')}
            >
              My Clips ({myClipsCount})
            </button>
            <button
              type="button"
              className={`prep-btn prep-btn--sm ${feedFilter === 'all' ? 'prep-btn--teal' : 'prep-btn--secondary'}`}
              onClick={() => setFeedFilter('all')}
            >
              All ({clips.length})
            </button>
          </div>
        </div>

        {visibleClips.length === 0 ? (
          <p className="prep-muted">
            {feedFilter === 'mine'
              ? `No clips from ${activeSubmitter || 'you'} yet. Search the transcript above or add one manually!`
              : 'No clips submitted for this episode yet.'}
          </p>
        ) : (
          <ul className="prep-cue-list" style={{ padding: 0 }}>
            {visibleClips.map((clip) => {
              const isMine =
                Boolean(activeSubmitter) &&
                clip.submitter_name.trim().toLowerCase() === activeSubmitter.toLowerCase();
              const maskTag =
                clip.hide_tag_from_others && (clip.glossary_tag === 'HIDDEN' || !isMine);
              const active = isClipActive(clip);

              return (
                <li key={clip.id} className={`prep-cue-row ${active ? '' : 'is-backup'}`.trim()}>
                  <div className="prep-cue-body">
                    <div className="prep-cue-meta">
                      <span className="prep-time-chip">{formatTimestamp(clip.timestamp_sec)}</span>
                      <span
                        className={`prep-host-pill prep-host-${getHostClass(clip.submitter_name)}`}
                      >
                        {clip.submitter_name}
                      </span>
                      {maskTag ? (
                        <span className="prep-tag-chip prep-tag-chip--hidden">
                          <EyeOff size={12} aria-hidden="true" />
                          <span>Hidden Tag</span>
                        </span>
                      ) : (
                        <span className="prep-tag-chip">{clip.glossary_tag}</span>
                      )}
                      {!active && <span className="prep-tag-chip">BACKUP</span>}
                    </div>

                    <div className="prep-clip-title">{clip.title}</div>
                    {clip.context_note && <div className="prep-clip-note">{clip.context_note}</div>}
                  </div>

                  {!isGuestMode && hostPin && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                      <button
                        type="button"
                        className="prep-btn prep-btn--secondary prep-btn--sm"
                        onClick={() => handleHostToggleBackup(clip)}
                      >
                        {active ? 'Make Backup' : 'Restore'}
                      </button>
                      <button
                        type="button"
                        className="prep-btn prep-btn--danger prep-btn--sm"
                        aria-label={`Delete clip ${clip.title}`}
                        onClick={() => handleHostDeleteClip(clip)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
