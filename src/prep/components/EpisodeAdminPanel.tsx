import React, { useId, useMemo, useRef, useState } from 'react';
import { Trash2, Upload } from 'lucide-react';
import { formatPlotActsAsMarkdown, parsePlotActsWithCues } from '../lib/acts';
import { PrepApiError, createPrepClip, deletePrepEpisode, upsertPrepEpisode } from '../lib/prepApi';
import type { PrepClip, PrepEpisode, PrepEpisodeStatus } from '../lib/types';
import { formatTimestamp, parseVtt } from '../lib/vtt';

export interface EpisodeAdminPanelProps {
  pin: string;
  initialEpisode?: PrepEpisode | null;
  existingClips?: PrepClip[];
  onSaved: (episode: PrepEpisode, importedClips?: PrepClip[], keepOpen?: boolean) => void;
  onDeleted?: (episodeId: string) => void;
  onCancel?: () => void;
}

function makeClipDedupeKey(submitterName: string, timestampSec: number, title: string): string {
  return `${submitterName.trim().toLowerCase()}|${timestampSec}|${title.trim().toLowerCase()}`;
}

const DEFAULT_ACTS_TEMPLATE = `## Act 1 (00:00-04:30)
Cold open & setup.

## Act 2 (04:30-09:00)
First turn & subplot introduction.

## Act 3 (09:00-13:30)
Mid-episode escalation.

## Act 4 (13:30-18:00)
Climax & fallout.

## Act 5 (18:00-22:30)
Resolution & final stinger.`;

function toLocalDatetimeValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function EpisodeAdminPanel({
  pin,
  initialEpisode = null,
  existingClips = [],
  onSaved,
  onDeleted,
  onCancel,
}: EpisodeAdminPanelProps) {
  const headingId = useId();
  const deleteDialogRef = useRef<HTMLDialogElement | null>(null);

  const [code, setCode] = useState(initialEpisode?.code || '');
  const [title, setTitle] = useState(initialEpisode?.title || '');
  const [airDate, setAirDate] = useState(initialEpisode?.air_date || '');
  const [writers, setWriters] = useState(initialEpisode?.writers || '');
  const [recordingAtLocal, setRecordingAtLocal] = useState(
    toLocalDatetimeValue(initialEpisode?.recording_at)
  );
  const [guestName, setGuestName] = useState(initialEpisode?.guest_name || '');
  const [chatKey, setChatKey] = useState(initialEpisode?.imessage_chat_key || 'default');
  const [status, setStatus] = useState<PrepEpisodeStatus>(initialEpisode?.status || 'open');
  const [vttRaw, setVttRaw] = useState(initialEpisode?.vtt_raw || '');
  const [actsRaw, setActsRaw] = useState(() =>
    initialEpisode?.plot_acts_json?.length
      ? formatPlotActsAsMarkdown(initialEpisode.plot_acts_json)
      : DEFAULT_ACTS_TEMPLATE
  );
  const [importDetectedCues, setImportDetectedCues] = useState(true);
  const [hideImportedTags, setHideImportedTags] = useState(true);

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const parsedVttCount = useMemo(() => parseVtt(vttRaw).length, [vttRaw]);
  const parsedActsPreview = useMemo(() => parsePlotActsWithCues(actsRaw), [actsRaw]);
  const activeCueCount = useMemo(
    () => parsedActsPreview.extractedCues.filter((c) => c.is_active && !c.is_backup).length,
    [parsedActsPreview.extractedCues]
  );
  const backupCueCount = parsedActsPreview.extractedCues.length - activeCueCount;

  async function handleVttFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setVttRaw(content);
      setErrorMsg('');
    } catch {
      setErrorMsg('Could not read the selected .vtt file.');
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');

    const cleanCode = code.trim().toUpperCase();
    const cleanTitle = title.trim();
    if (!cleanCode || !cleanTitle) {
      setErrorMsg('Episode code (e.g. S02E15) and title are required.');
      return;
    }

    if (parsedActsPreview.error) {
      setErrorMsg(parsedActsPreview.error);
      return;
    }

    let recordingIso: string | null = null;
    if (recordingAtLocal.trim()) {
      const parsedDate = new Date(recordingAtLocal);
      if (!Number.isNaN(parsedDate.getTime())) {
        recordingIso = parsedDate.toISOString();
      }
    }

    const shouldImport =
      importDetectedCues && status === 'open' && parsedActsPreview.extractedCues.length > 0;

    setSaving(true);
    try {
      const saved = await upsertPrepEpisode(pin, {
        id: initialEpisode?.id || null,
        code: cleanCode,
        title: cleanTitle,
        air_date: airDate.trim() || null,
        writers: writers.trim() || null,
        recording_at: recordingIso,
        imessage_chat_key: chatKey.trim() || 'default',
        guest_name: guestName.trim() || null,
        vtt_raw: vttRaw,
        plot_acts_json: shouldImport ? parsedActsPreview.cleanActs : parsedActsPreview.acts,
        status,
      });

      const importedClips: PrepClip[] = [];
      let skippedDuplicates = 0;
      const importErrors: string[] = [];

      if (shouldImport) {
        const seenKeys = new Set(
          existingClips.map((c) => makeClipDedupeKey(c.submitter_name, c.timestamp_sec, c.title))
        );

        for (const cue of parsedActsPreview.extractedCues) {
          const key = makeClipDedupeKey(cue.submitter_name, cue.timestamp_sec, cue.title);
          if (seenKeys.has(key)) {
            skippedDuplicates += 1;
            continue;
          }

          try {
            const created = await createPrepClip({
              episode_id: saved.id,
              submitter_name: cue.submitter_name,
              timestamp_sec: cue.timestamp_sec,
              timestamp_display: cue.timestamp_display,
              title: cue.title,
              context_note: cue.context_note,
              glossary_tag: cue.glossary_tag,
              hide_tag_from_others: hideImportedTags || cue.hide_tag_from_others,
              is_active: cue.is_active,
              is_backup: cue.is_backup,
            });
            importedClips.push(created);
            seenKeys.add(key);
          } catch (err) {
            const reason = err instanceof PrepApiError ? err.message : 'Failed to create clip.';
            importErrors.push(`${cue.timestamp_display} "${cue.title}": ${reason}`);
          }
        }
      }

      if (importErrors.length > 0) {
        setErrorMsg(
          `Saved ${saved.code}, imported ${importedClips.length} clip(s), but ${importErrors.length} failed: ${importErrors[0]}`
        );
        onSaved(saved, importedClips, true);
      } else {
        const importSummary = shouldImport
          ? ` Imported ${importedClips.length} clip card${importedClips.length === 1 ? '' : 's'}${skippedDuplicates > 0 ? ` (${skippedDuplicates} already existed)` : ''}.`
          : '';
        setSuccessMsg(`Saved ${saved.code} — ${saved.title}.${importSummary}`);
        if (shouldImport) {
          setActsRaw(formatPlotActsAsMarkdown(saved.plot_acts_json));
        }
        onSaved(saved, importedClips, false);
      }
    } catch (err) {
      setErrorMsg(err instanceof PrepApiError ? err.message : 'Failed to save episode.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!initialEpisode?.id) return;
    setDeleting(true);
    setErrorMsg('');
    try {
      await deletePrepEpisode(pin, initialEpisode.id);
      deleteDialogRef.current?.close();
      onDeleted?.(initialEpisode.id);
    } catch (err) {
      setErrorMsg(err instanceof PrepApiError ? err.message : 'Failed to delete episode.');
      deleteDialogRef.current?.close();
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section className="prep-card" aria-labelledby={headingId}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.75rem',
          flexWrap: 'wrap',
          marginBottom: '1rem',
        }}
      >
        <div>
          <span className="prep-eyebrow">Episode Setup</span>
          <h2 id={headingId} className="prep-section-title">
            {initialEpisode ? `Edit ${initialEpisode.code}` : 'Create Prep Episode'}
          </h2>
        </div>
        {onCancel && (
          <button
            type="button"
            className="prep-btn prep-btn--secondary prep-btn--sm"
            onClick={onCancel}
          >
            Close
          </button>
        )}
      </div>

      <form onSubmit={handleSubmit} noValidate>
        <div className="prep-grid-2">
          <div className="prep-form-group">
            <label htmlFor="prep-ep-code" className="prep-label">
              Episode Code *
            </label>
            <input
              id="prep-ep-code"
              name="code"
              type="text"
              className="prep-input"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="S02E15"
              autoCorrect="off"
              autoCapitalize="characters"
              spellCheck={false}
              required
            />
          </div>

          <div className="prep-form-group">
            <label htmlFor="prep-ep-status" className="prep-label">
              Prep Status
            </label>
            <select
              id="prep-ep-status"
              name="status"
              className="prep-select"
              value={status}
              onChange={(e) => setStatus(e.target.value as PrepEpisodeStatus)}
            >
              <option value="open">Open (Accepting Clips)</option>
              <option value="locked">Locked (Run-of-Show Ready)</option>
              <option value="recorded">Recorded</option>
              <option value="archived">Archived</option>
            </select>
          </div>
        </div>

        <div className="prep-form-group">
          <label htmlFor="prep-ep-title" className="prep-label">
            Episode Title *
          </label>
          <input
            id="prep-ep-title"
            name="title"
            type="text"
            className="prep-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Dammit Janet!"
            required
          />
        </div>

        <div className="prep-grid-2">
          <div className="prep-form-group">
            <label htmlFor="prep-ep-airdate" className="prep-label">
              Air Date
            </label>
            <input
              id="prep-ep-airdate"
              name="air_date"
              type="text"
              className="prep-input"
              value={airDate}
              onChange={(e) => setAirDate(e.target.value)}
              placeholder="2000-06-13"
            />
          </div>

          <div className="prep-form-group">
            <label htmlFor="prep-ep-writers" className="prep-label">
              Writers
            </label>
            <input
              id="prep-ep-writers"
              name="writers"
              type="text"
              className="prep-input"
              value={writers}
              onChange={(e) => setWriters(e.target.value)}
              placeholder="Mike Barker & Matt Weitzman"
            />
          </div>
        </div>

        <div className="prep-grid-2">
          <div className="prep-form-group">
            <label htmlFor="prep-ep-recording" className="prep-label">
              Recording Date &amp; Time
            </label>
            <input
              id="prep-ep-recording"
              name="recording_at"
              type="datetime-local"
              className="prep-input"
              value={recordingAtLocal}
              onChange={(e) => setRecordingAtLocal(e.target.value)}
            />
          </div>

          <div className="prep-form-group">
            <label htmlFor="prep-ep-guest" className="prep-label">
              Guest Name (Optional)
            </label>
            <input
              id="prep-ep-guest"
              name="guest_name"
              type="text"
              className="prep-input"
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
              placeholder="Leave blank for 3-host episode"
            />
          </div>
        </div>

        <div className="prep-form-group">
          <label htmlFor="prep-ep-chatkey" className="prep-label">
            Target iMessage Chat Key
          </label>
          <input
            id="prep-ep-chatkey"
            name="imessage_chat_key"
            type="text"
            className="prep-input"
            value={chatKey}
            onChange={(e) => setChatKey(e.target.value)}
            placeholder="default"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </div>

        <div className="prep-form-group">
          <label htmlFor="prep-ep-vtt-file" className="prep-label">
            Episode Transcript (.vtt)
          </label>
          <span className="prep-hint">
            Upload a `.vtt` file or paste VTT text below. Parsed cues: {parsedVttCount}.
          </span>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '0.5rem',
              alignItems: 'center',
              marginBottom: '0.45rem',
            }}
          >
            <label
              className="prep-btn prep-btn--secondary prep-btn--sm"
              style={{ cursor: 'pointer' }}
            >
              <Upload size={15} aria-hidden="true" />
              <span>Upload .vtt File</span>
              <input
                id="prep-ep-vtt-file"
                type="file"
                accept=".vtt,.srt,text/vtt,text/plain"
                onChange={handleVttFile}
                className="prep-visually-hidden"
              />
            </label>
            {vttRaw && (
              <button
                type="button"
                className="prep-btn prep-btn--secondary prep-btn--sm"
                onClick={() => setVttRaw('')}
              >
                Clear Transcript
              </button>
            )}
          </div>
          <textarea
            aria-label="Raw VTT Transcript Text"
            className="prep-textarea"
            rows={4}
            value={vttRaw}
            onChange={(e) => setVttRaw(e.target.value)}
            placeholder="WEBVTT&#10;&#10;00:01:12.000 --> 00:01:15.500&#10;What the deuce?"
          />
        </div>

        <div className="prep-form-group">
          <label htmlFor="prep-ep-acts" className="prep-label">
            5 Act Chunks (Markdown Headings or JSON Array)
          </label>
          <span className="prep-hint">
            Use `## Act 1 (00:00-04:30)` followed by plot summary, or paste a JSON array of
            &#123;title, start_sec, end_sec, summary_md&#125;.
          </span>
          <textarea
            id="prep-ep-acts"
            name="plot_acts"
            className="prep-textarea"
            rows={8}
            value={actsRaw}
            onChange={(e) => setActsRaw(e.target.value)}
          />
          {parsedActsPreview.error ? (
            <div className="prep-alert prep-alert--error" role="alert">
              {parsedActsPreview.error}
            </div>
          ) : (
            <>
              <div
                style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.25rem' }}
              >
                {parsedActsPreview.acts.map((act, idx) => (
                  <span key={`${act.title}-${idx}`} className="prep-tag-chip">
                    {act.title}: {formatTimestamp(act.start_sec)}–{formatTimestamp(act.end_sec)}
                  </span>
                ))}
              </div>

              {parsedActsPreview.extractedCues.length > 0 && (
                <div
                  className="prep-alert prep-alert--info"
                  style={{
                    marginTop: '0.75rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.55rem',
                  }}
                >
                  <div>
                    Detected <strong>{parsedActsPreview.extractedCues.length}</strong> cue line
                    {parsedActsPreview.extractedCues.length === 1 ? '' : 's'} ({activeCueCount}{' '}
                    active, {backupCueCount} backup) across your Acts.
                  </div>

                  <label className="prep-checkbox-row" style={{ background: '#ffffff' }}>
                    <input
                      type="checkbox"
                      checked={importDetectedCues && status === 'open'}
                      disabled={status !== 'open'}
                      onChange={(e) => setImportDetectedCues(e.target.checked)}
                    />
                    <span>
                      Import detected cue lines as clip cards &amp; strip them from Act summaries
                    </span>
                  </label>

                  {status !== 'open' && (
                    <span className="prep-hint" style={{ color: '#1a1a1a' }}>
                      Change Prep Status to <strong>Open</strong> to import cue lines as clip cards.
                    </span>
                  )}

                  {importDetectedCues && status === 'open' && (
                    <label className="prep-checkbox-row" style={{ background: '#ffffff' }}>
                      <input
                        type="checkbox"
                        checked={hideImportedTags}
                        onChange={(e) => setHideImportedTags(e.target.checked)}
                      />
                      <span>Hide tags on imported clips from other hosts</span>
                    </label>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {errorMsg && (
          <div
            className="prep-alert prep-alert--error"
            role="alert"
            style={{ marginBottom: '1rem' }}
          >
            {errorMsg}
          </div>
        )}
        {successMsg && (
          <div
            className="prep-alert prep-alert--success"
            role="status"
            style={{ marginBottom: '1rem' }}
          >
            {successMsg}
          </div>
        )}

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            gap: '0.75rem',
          }}
        >
          <button type="submit" className="prep-btn prep-btn--primary" disabled={saving}>
            {saving
              ? 'Saving Episode…'
              : initialEpisode
                ? 'Save Episode Changes'
                : 'Create Episode'}
          </button>

          {initialEpisode && onDeleted && (
            <button
              type="button"
              className="prep-btn prep-btn--danger prep-btn--sm"
              onClick={() => deleteDialogRef.current?.showModal()}
            >
              <Trash2 size={15} aria-hidden="true" />
              <span>Delete Episode</span>
            </button>
          )}
        </div>
      </form>

      {initialEpisode && (
        <dialog
          ref={deleteDialogRef}
          className="prep-dialog"
          aria-labelledby="prep-delete-ep-title"
          onClose={() => {
            if (deleteDialogRef.current) deleteDialogRef.current.returnValue = '';
          }}
        >
          <h1
            id="prep-delete-ep-title"
            className="prep-section-title"
            style={{ marginBottom: '0.5rem' }}
          >
            Delete {initialEpisode.code}?
          </h1>
          <p className="prep-muted" style={{ marginBottom: '1.25rem' }}>
            This permanently deletes {initialEpisode.code} and all submitted prep clips for it.
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem' }}>
            <button
              type="button"
              className="prep-btn prep-btn--secondary"
              autoFocus
              onClick={() => deleteDialogRef.current?.close('cancel')}
            >
              Cancel
            </button>
            <button
              type="button"
              className="prep-btn prep-btn--danger"
              disabled={deleting}
              onClick={handleConfirmDelete}
            >
              {deleting ? 'Deleting…' : 'Delete Forever'}
            </button>
          </div>
        </dialog>
      )}
    </section>
  );
}
