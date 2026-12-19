import React, { useMemo, useRef, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, Lock, Pencil, Trash2, Zap } from 'lucide-react';
import { slotClipsIntoActs } from '../lib/acts';
import { buildCuePlayerBlock, buildObsidianNote } from '../lib/exports';
import {
  computeClipOverlaps,
  computeHostCounts,
  computeSameHostDuplicates,
  isClipActive,
} from '../lib/overlaps';
import { PrepApiError, deletePrepClip, setPrepClipStatus } from '../lib/prepApi';
import type { PrepClip, PrepEpisode } from '../lib/types';
import { formatTimestamp } from '../lib/vtt';
import { CopyActionButton } from './CopyActionButton';
import { EpisodeAdminPanel } from './EpisodeAdminPanel';

export interface PrepDashboardViewProps {
  episode: PrepEpisode;
  clips: PrepClip[];
  pin: string;
  revealBlindTags: boolean;
  revealingTags?: boolean;
  onToggleRevealBlindTags: () => void;
  onEpisodeUpdated: (episode: PrepEpisode, importedClips?: PrepClip[]) => void;
  onEpisodeDeleted: () => void;
  onClipUpdated: (clip: PrepClip) => void;
  onClipDeleted: (clipId: string) => void;
  onLockPin: () => void;
  onNavigate: (path: string) => void;
}

function getHostClass(name: string): string {
  const lower = name.trim().toLowerCase();
  if (lower === 'jason') return 'jason';
  if (lower === 'collin') return 'collin';
  if (lower === 'tyler') return 'tyler';
  return 'guest';
}

export function PrepDashboardView({
  episode,
  clips,
  pin,
  revealBlindTags,
  revealingTags = false,
  onToggleRevealBlindTags,
  onEpisodeUpdated,
  onEpisodeDeleted,
  onClipUpdated,
  onClipDeleted,
  onLockPin,
  onNavigate,
}: PrepDashboardViewProps) {
  const [showAdminPanel, setShowAdminPanel] = useState(false);
  const [dismissedOverlaps, setDismissedOverlaps] = useState<Set<string>>(() => new Set());
  const [dismissedDuplicates, setDismissedDuplicates] = useState<Set<string>>(() => new Set());
  const [pendingClipIds, setPendingClipIds] = useState<Set<string>>(() => new Set());
  const [actionError, setActionError] = useState('');

  const [clipToDelete, setClipToDelete] = useState<PrepClip | null>(null);
  const deleteDialogRef = useRef<HTMLDialogElement | null>(null);

  const actBuckets = useMemo(
    () => slotClipsIntoActs(clips, episode.plot_acts_json),
    [clips, episode.plot_acts_json]
  );

  const overlapsMap = useMemo(() => computeClipOverlaps(clips), [clips]);
  const sameHostDupesMap = useMemo(() => computeSameHostDuplicates(clips), [clips]);
  const counts = useMemo(
    () => computeHostCounts(clips, episode.guest_name),
    [clips, episode.guest_name]
  );

  function setClipBusy(clipId: string, busy: boolean) {
    setPendingClipIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(clipId);
      else next.delete(clipId);
      return next;
    });
  }

  async function handleSetClipState(clip: PrepClip, nextActive: boolean) {
    const prevState = clip;
    const optimistic: PrepClip = {
      ...clip,
      is_active: nextActive,
      is_backup: !nextActive,
    };
    setActionError('');
    setClipBusy(clip.id, true);
    onClipUpdated(optimistic);

    try {
      const updated = await setPrepClipStatus(pin, clip.id, nextActive, !nextActive);
      onClipUpdated(updated);
    } catch (err) {
      onClipUpdated(prevState);
      setActionError(err instanceof PrepApiError ? err.message : 'Failed to update clip status.');
    } finally {
      setClipBusy(clip.id, false);
    }
  }

  function handleKeepBoth(clipId: string, otherClipIds: string[]) {
    setDismissedOverlaps((prev) => {
      const next = new Set(prev);
      next.add(clipId);
      for (const id of otherClipIds) next.add(id);
      return next;
    });
  }

  function handleKeepDuplicate(clipId: string, otherClipIds: string[]) {
    setDismissedDuplicates((prev) => {
      const next = new Set(prev);
      next.add(clipId);
      for (const id of otherClipIds) next.add(id);
      return next;
    });
  }

  function openDeleteDialog(clip: PrepClip) {
    setClipToDelete(clip);
    deleteDialogRef.current?.showModal();
  }

  async function confirmDeleteClip() {
    if (!clipToDelete) return;
    const target = clipToDelete;
    setActionError('');
    setClipBusy(target.id, true);
    try {
      await deletePrepClip(pin, target.id);
      onClipDeleted(target.id);
      deleteDialogRef.current?.close();
      setClipToDelete(null);
    } catch (err) {
      setActionError(err instanceof PrepApiError ? err.message : 'Failed to delete clip.');
      deleteDialogRef.current?.close();
    } finally {
      setClipBusy(target.id, false);
    }
  }

  return (
    <div className="prep-shell">
      {/* Top Header */}
      <header className="prep-card">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '0.75rem',
          }}
        >
          <div>
            <span className="prep-eyebrow">Host Run-of-Show Dashboard</span>
            <h1 className="prep-page-title">
              {episode.code} — {episode.title}
            </h1>
            <p className="prep-muted" style={{ marginTop: '0.35rem' }}>
              <span className={`prep-status-chip prep-status-chip--${episode.status}`}>
                {episode.status}
              </span>
              {episode.guest_name ? ` · Guest: ${episode.guest_name}` : ''}
              {episode.imessage_chat_key ? ` · Chat: ${episode.imessage_chat_key}` : ''}
            </p>
          </div>

          <div className="prep-toolbar-row">
            <button
              type="button"
              className="prep-btn prep-btn--secondary prep-btn--sm"
              onClick={() => onNavigate(`/prep/${episode.code.toLowerCase()}`)}
            >
              <ArrowLeft size={15} aria-hidden="true" />
              <span>Submission View</span>
            </button>
            <button
              type="button"
              className="prep-btn prep-btn--secondary prep-btn--sm"
              onClick={() => onNavigate('/prep')}
            >
              All Episodes
            </button>
            <button
              type="button"
              className={`prep-btn prep-btn--sm ${showAdminPanel ? 'prep-btn--teal' : 'prep-btn--secondary'}`}
              onClick={() => setShowAdminPanel((prev) => !prev)}
            >
              <Pencil size={14} aria-hidden="true" />
              <span>{showAdminPanel ? 'Hide Setup' : 'Edit Episode'}</span>
            </button>
            <button
              type="button"
              className="prep-btn prep-btn--secondary prep-btn--sm"
              onClick={onLockPin}
              title="Lock host controls"
            >
              <Lock size={14} aria-hidden="true" />
              <span>Lock</span>
            </button>
          </div>
        </div>

        <div
          className="prep-toolbar-row"
          style={{ marginTop: '0.9rem', paddingTop: '0.85rem', borderTop: '2px dashed #d4d4d0' }}
        >
          <CopyActionButton
            label="Copy Host Link"
            getText={() => `${window.location.origin}/prep/${episode.code.toLowerCase()}`}
          />
          <CopyActionButton
            label="Copy Guest Link (?guest=1)"
            getText={() => `${window.location.origin}/prep/${episode.code.toLowerCase()}?guest=1`}
          />
        </div>
      </header>

      {showAdminPanel && (
        <EpisodeAdminPanel
          pin={pin}
          initialEpisode={episode}
          existingClips={clips}
          onSaved={(updated, importedClips, keepOpen) => {
            onEpisodeUpdated(updated, importedClips);
            if (!keepOpen) {
              setShowAdminPanel(false);
            }
          }}
          onDeleted={onEpisodeDeleted}
          onCancel={() => setShowAdminPanel(false)}
        />
      )}

      {/* Sticky Summary & One-Click Export Bar */}
      <section className="prep-sticky-summary" aria-label="Run-of-show summary and exports">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          <div className="prep-summary-line">{counts.summaryLine}</div>
          <span className="prep-hint" style={{ fontWeight: 700 }}>
            Obsidian Polarity: ☐ Active · ☑ Skipped / Backup
          </span>
        </div>

        <div className="prep-toolbar-row">
          <CopyActionButton
            label="Copy Obsidian Note"
            variant="primary"
            size="sm"
            getText={() => buildObsidianNote(episode, clips, { revealHiddenTags: revealBlindTags })}
          />
          <CopyActionButton
            label="Copy Cue Player Block"
            variant="teal"
            size="sm"
            getText={() =>
              buildCuePlayerBlock(episode, clips, { revealHiddenTags: revealBlindTags })
            }
          />
          <button
            type="button"
            className={`prep-btn prep-btn--sm ${revealBlindTags ? 'prep-btn--primary' : 'prep-btn--secondary'}`}
            aria-pressed={revealBlindTags}
            disabled={revealingTags}
            onClick={onToggleRevealBlindTags}
          >
            {revealBlindTags ? (
              <Eye size={15} aria-hidden="true" />
            ) : (
              <EyeOff size={15} aria-hidden="true" />
            )}
            <span>
              {revealingTags
                ? 'Updating…'
                : revealBlindTags
                  ? 'Blind Tags: Revealed'
                  : 'Blind Tags: Hidden'}
            </span>
          </button>
        </div>

        {actionError && (
          <div className="prep-alert prep-alert--error" role="alert">
            {actionError}
          </div>
        )}
      </section>

      {/* Chronological 5-Act Run-of-Show */}
      {actBuckets.map((bucket) => {
        const activeInAct = bucket.clips.filter((c) => isClipActive(c)).length;
        return (
          <section key={`${bucket.act.title}-${bucket.actIndex}`} className="prep-act-card">
            <div className="prep-act-header">
              <div>
                <h2 className="prep-section-title" style={{ fontSize: '1.25rem' }}>
                  {bucket.act.title}
                </h2>
              </div>
              <div
                style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}
              >
                <span className="prep-time-chip">
                  {formatTimestamp(bucket.act.start_sec)}–{formatTimestamp(bucket.act.end_sec)}
                </span>
                <span className="prep-tag-chip">
                  {activeInAct} active / {bucket.clips.length} total
                </span>
              </div>
            </div>

            {bucket.act.summary_md && (
              <div className="prep-act-summary">{bucket.act.summary_md}</div>
            )}

            {bucket.clips.length === 0 ? (
              <p className="prep-muted" style={{ padding: '0.9rem 1rem', margin: 0 }}>
                No clips slotted in this Act yet.
              </p>
            ) : (
              <ul className="prep-cue-list">
                {bucket.clips.map((clip) => {
                  const active = isClipActive(clip);
                  // Obsidian-inverted polarity: unchecked = Active, checked = Skipped/Backup
                  const isCheckedBackup = !active;
                  const overlaps = overlapsMap.get(clip.id) || [];
                  const activeOverlaps = overlaps.filter((o) => o.isBothActive);
                  const showOverlapWarning =
                    activeOverlaps.length > 0 && !dismissedOverlaps.has(clip.id);
                  const sameHostDupes = sameHostDupesMap.get(clip.id) || [];
                  const showDuplicateWarning =
                    sameHostDupes.length > 0 && !dismissedDuplicates.has(clip.id);
                  const isBusy = pendingClipIds.has(clip.id);
                  const maskTag = clip.hide_tag_from_others && !revealBlindTags;

                  return (
                    <li
                      key={clip.id}
                      className={`prep-cue-row ${isCheckedBackup ? 'is-backup' : ''} ${showOverlapWarning ? 'is-overlap-active' : ''} ${showDuplicateWarning ? 'is-duplicate' : ''}`.trim()}
                    >
                      <input
                        type="checkbox"
                        className="prep-obsidian-chk"
                        checked={isCheckedBackup}
                        disabled={isBusy}
                        aria-label={
                          isCheckedBackup
                            ? `Restore active cue ${formatTimestamp(clip.timestamp_sec)} ${clip.title}`
                            : `Mark as backup/skip ${formatTimestamp(clip.timestamp_sec)} ${clip.title}`
                        }
                        onChange={(e) => handleSetClipState(clip, !e.target.checked)}
                      />

                      <div className="prep-cue-body">
                        <div className="prep-cue-meta">
                          <span className="prep-time-chip">
                            {formatTimestamp(clip.timestamp_sec)}
                          </span>
                          <span
                            className={`prep-host-pill prep-host-${getHostClass(clip.submitter_name)}`}
                          >
                            {clip.submitter_name}
                          </span>
                          {maskTag ? (
                            <span className="prep-tag-chip prep-tag-chip--hidden">
                              <EyeOff size={12} aria-hidden="true" />
                              <span>HIDDEN</span>
                            </span>
                          ) : (
                            <span className="prep-tag-chip">{clip.glossary_tag}</span>
                          )}
                          {isCheckedBackup && <span className="prep-tag-chip">BACKUP</span>}
                        </div>

                        <div className="prep-clip-title">{clip.title}</div>
                        {clip.context_note && (
                          <div className="prep-clip-note">{clip.context_note}</div>
                        )}

                        {showOverlapWarning && (
                          <div className="prep-overlap-banner" role="status">
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.35rem',
                                flexWrap: 'wrap',
                              }}
                            >
                              <Zap size={15} aria-hidden="true" />
                              <span>
                                OVERLAP within ±20s:{' '}
                                {activeOverlaps
                                  .map(
                                    (o) =>
                                      `${o.otherSubmitter} at ${formatTimestamp(o.otherTimestampSec)} (${o.diffSec >= 0 ? '+' : '-'}${Math.abs(o.diffSec)}s)`
                                  )
                                  .join(' · ')}
                              </span>
                            </div>
                            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="prep-btn prep-btn--secondary prep-btn--sm"
                                onClick={() =>
                                  handleKeepBoth(
                                    clip.id,
                                    activeOverlaps.map((o) => o.otherClipId)
                                  )
                                }
                              >
                                Keep Both
                              </button>
                              <button
                                type="button"
                                className="prep-btn prep-btn--primary prep-btn--sm"
                                disabled={isBusy}
                                onClick={() => handleSetClipState(clip, false)}
                              >
                                Demote Mine to Backup
                              </button>
                            </div>
                          </div>
                        )}

                        {showDuplicateWarning && (
                          <div
                            className="prep-overlap-banner prep-overlap-banner--duplicate"
                            role="status"
                          >
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.35rem',
                                flexWrap: 'wrap',
                              }}
                            >
                              <Zap size={15} aria-hidden="true" />
                              <span>
                                POSSIBLE DUPLICATE (same host within ±10s):{' '}
                                {sameHostDupes
                                  .map(
                                    (d) =>
                                      `${formatTimestamp(d.otherTimestampSec)} "${d.otherTitle}" (${d.otherIsActive ? 'Active' : 'Backup'})`
                                  )
                                  .join(' · ')}
                              </span>
                            </div>
                            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="prep-btn prep-btn--secondary prep-btn--sm"
                                onClick={() =>
                                  handleKeepDuplicate(
                                    clip.id,
                                    sameHostDupes.map((d) => d.otherClipId)
                                  )
                                }
                              >
                                Keep Both
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        className="prep-btn prep-btn--danger prep-btn--sm"
                        aria-label={`Delete clip ${clip.title}`}
                        disabled={isBusy}
                        onClick={() => openDeleteDialog(clip)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}

      {/* Native Confirm Delete Clip Dialog */}
      <dialog
        ref={deleteDialogRef}
        className="prep-dialog"
        aria-labelledby="prep-delete-clip-title"
        onClose={() => {
          if (deleteDialogRef.current) deleteDialogRef.current.returnValue = '';
          setClipToDelete(null);
        }}
      >
        <h1
          id="prep-delete-clip-title"
          className="prep-section-title"
          style={{ marginBottom: '0.5rem' }}
        >
          Delete Clip?
        </h1>
        <p className="prep-muted" style={{ marginBottom: '1.25rem' }}>
          {clipToDelete
            ? `Remove "${clipToDelete.title}" (${formatTimestamp(clipToDelete.timestamp_sec)} by ${clipToDelete.submitter_name})?`
            : 'Remove this clip?'}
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
          <button type="button" className="prep-btn prep-btn--danger" onClick={confirmDeleteClip}>
            Delete Clip
          </button>
        </div>
      </dialog>
    </div>
  );
}
