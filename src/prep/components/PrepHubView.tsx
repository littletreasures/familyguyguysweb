import React, { useState } from 'react';
import { LayoutDashboard, Lock, Plus, Send } from 'lucide-react';
import type { PrepEpisode } from '../lib/types';
import { CopyActionButton } from './CopyActionButton';
import { EpisodeAdminPanel } from './EpisodeAdminPanel';

export interface PrepHubViewProps {
  episodes: PrepEpisode[];
  pin: string;
  onEpisodeCreated: (episode: PrepEpisode) => void;
  onLockPin: () => void;
  onNavigate: (path: string) => void;
}

export function PrepHubView({
  episodes,
  pin,
  onEpisodeCreated,
  onLockPin,
  onNavigate,
}: PrepHubViewProps) {
  const [showCreate, setShowCreate] = useState(episodes.length === 0);

  return (
    <div className="prep-shell">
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
            <span className="prep-eyebrow">Family Guy Guys · Internal Tool</span>
            <h1 className="prep-page-title">FGG Prep Hub</h1>
            <p className="prep-muted" style={{ marginTop: '0.35rem' }}>
              Create upcoming episode prep sheets, upload `.vtt` transcripts, share host/guest
              links, and export Cue Player run-of-show blocks.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="prep-btn prep-btn--primary prep-btn--sm"
              onClick={() => setShowCreate((prev) => !prev)}
            >
              <Plus size={15} aria-hidden="true" />
              <span>{showCreate ? 'Close New Episode' : 'New Episode'}</span>
            </button>
            <button
              type="button"
              className="prep-btn prep-btn--secondary prep-btn--sm"
              onClick={onLockPin}
            >
              <Lock size={14} aria-hidden="true" />
              <span>Lock</span>
            </button>
          </div>
        </div>
      </header>

      {showCreate && (
        <EpisodeAdminPanel
          pin={pin}
          onSaved={(created) => {
            onEpisodeCreated(created);
            setShowCreate(false);
          }}
          onCancel={() => setShowCreate(false)}
        />
      )}

      <section className="prep-card" aria-label="Prep episodes list">
        <span className="prep-eyebrow">Active &amp; Past Episodes</span>
        <h2 className="prep-section-title" style={{ marginBottom: '0.9rem' }}>
          Episodes ({episodes.length})
        </h2>

        {episodes.length === 0 ? (
          <p className="prep-muted">
            No prep episodes yet. Use the form above to create your first episode (e.g. `S02E15`).
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            {episodes.map((ep) => {
              const lowerCode = ep.code.toLowerCase();
              return (
                <article
                  key={ep.id}
                  style={{
                    border: '2px solid var(--black, #1a1a1a)',
                    borderRadius: '8px',
                    padding: '1rem',
                    background: 'var(--off-white, #f5f4f0)',
                    boxShadow: '2px 2px 0 var(--black, #1a1a1a)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.65rem',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '0.5rem',
                    }}
                  >
                    <div>
                      <span
                        className={`prep-status-chip prep-status-chip--${ep.status}`}
                        style={{ marginRight: '0.5rem' }}
                      >
                        {ep.status}
                      </span>
                      <strong style={{ fontSize: '1.1rem' }}>
                        {ep.code} — {ep.title}
                      </strong>
                    </div>
                    {ep.guest_name && (
                      <span className="prep-host-pill prep-host-guest">Guest: {ep.guest_name}</span>
                    )}
                  </div>

                  <div className="prep-muted" style={{ fontSize: '0.84rem' }}>
                    {ep.plot_acts_json.length} Acts ·{' '}
                    {ep.vtt_raw.trim() ? 'Transcript uploaded' : 'No VTT yet'}
                    {ep.recording_at
                      ? ` · Recording: ${new Date(ep.recording_at).toLocaleString()}`
                      : ''}
                  </div>

                  <div className="prep-toolbar-row">
                    <button
                      type="button"
                      className="prep-btn prep-btn--primary prep-btn--sm"
                      onClick={() => onNavigate(`/prep/${lowerCode}`)}
                    >
                      <Send size={14} aria-hidden="true" />
                      <span>Open Submit View</span>
                    </button>
                    <button
                      type="button"
                      className="prep-btn prep-btn--teal prep-btn--sm"
                      onClick={() => onNavigate(`/prep/${lowerCode}/dashboard`)}
                    >
                      <LayoutDashboard size={14} aria-hidden="true" />
                      <span>Dashboard</span>
                    </button>
                    <CopyActionButton
                      label="Copy Guest Link"
                      getText={() => `${window.location.origin}/prep/${lowerCode}?guest=1`}
                    />
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
