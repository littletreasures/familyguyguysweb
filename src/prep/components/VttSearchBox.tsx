import React, { useId, useMemo, useState } from 'react';
import { Search, Sparkles } from 'lucide-react';
import {
  TRANSCRIPT_LEAD_IN_SEC,
  buildSelectedTranscriptCue,
  parseVtt,
  searchVttCues,
} from '../lib/vtt';
import type { SelectedTranscriptCue, VttSearchResult } from '../lib/types';

export type { SelectedTranscriptCue };

export interface VttSearchBoxProps {
  vttRaw: string;
  onSelectCue: (cue: SelectedTranscriptCue) => void;
}

function renderHighlightedText(text: string, query: string): React.ReactNode {
  const clean = query.trim();
  if (!clean) return text;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tokens = escaped.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return text;
  const pattern = new RegExp(`(${tokens.join('|')})`, 'gi');
  const parts = text.split(pattern);

  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark key={idx}>{part}</mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export function VttSearchBox({ vttRaw, onSelectCue }: VttSearchBoxProps) {
  const searchId = useId();
  const [query, setQuery] = useState('');

  const cues = useMemo(() => parseVtt(vttRaw), [vttRaw]);
  const results = useMemo<VttSearchResult[]>(() => {
    if (!query.trim()) return [];
    return searchVttCues(cues, query, 40);
  }, [cues, query]);

  return (
    <section className="prep-card" aria-labelledby={`${searchId}-heading`}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
          marginBottom: '0.75rem',
        }}
      >
        <div>
          <span className="prep-eyebrow">Step 2 · Instant Timestamp Lookup</span>
          <h2 id={`${searchId}-heading`} className="prep-section-title">
            Search Episode Transcript
          </h2>
        </div>
        {cues.length > 0 && (
          <span className="prep-tag-chip">{cues.length} transcript lines loaded</span>
        )}
      </div>

      {cues.length === 0 ? (
        <div className="prep-alert prep-alert--info">
          No `.vtt` transcript has been uploaded for this episode yet. You can still type a
          timestamp manually (like `04:20`) below.
        </div>
      ) : (
        <search>
          <div className="prep-form-group" style={{ marginBottom: 0 }}>
            <label htmlFor={searchId} className="prep-label">
              Keyword or Quote
            </label>
            <span className="prep-hint">
              Type a word or phrase (e.g. &ldquo;colonel&rdquo; or &ldquo;curtains&rdquo;) and tap
              any match to fill the title and a timestamp {TRANSCRIPT_LEAD_IN_SEC}s earlier for
              setup.
            </span>
            <div style={{ position: 'relative' }}>
              <input
                id={searchId}
                name="vtt_search"
                type="search"
                className="prep-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search dialogue…"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="search"
                style={{ paddingLeft: '2.5rem' }}
              />
              <Search
                size={18}
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: '0.8rem',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  pointerEvents: 'none',
                  opacity: 0.65,
                }}
              />
            </div>
          </div>

          <div
            aria-live="polite"
            className="prep-muted"
            style={{ marginTop: '0.5rem', fontSize: '0.82rem' }}
          >
            {query.trim()
              ? results.length === 0
                ? `No transcript lines matched "${query.trim()}".`
                : `Showing ${results.length} ${results.length === 1 ? 'match' : 'matches'} — tap one to auto-fill your clip:`
              : `Try searching any line, character, or cutaway from the episode.`}
          </div>

          {results.length > 0 && (
            <div className="prep-vtt-results">
              {results.map((hit) => {
                const selectedCue = buildSelectedTranscriptCue(hit);
                const offsetSec = hit.cue.startSec - selectedCue.timestampSec;
                return (
                  <button
                    key={`${hit.cue.index}-${hit.cue.startSec}`}
                    type="button"
                    className="prep-vtt-hit"
                    onClick={() => onSelectCue(selectedCue)}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.5rem',
                        flexWrap: 'wrap',
                      }}
                    >
                      <span className="prep-time-chip">{hit.cue.timestampDisplay}</span>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.25rem',
                          fontSize: '0.75rem',
                          fontWeight: 700,
                          color: 'var(--teal, #1a6b6b)',
                        }}
                      >
                        <Sparkles size={13} aria-hidden="true" />
                        {offsetSec > 0
                          ? `Tap to use ${selectedCue.timestampDisplay} (-${offsetSec}s)`
                          : `Tap to use ${selectedCue.timestampDisplay}`}
                      </span>
                    </div>

                    {hit.before.map((prev) => (
                      <div key={prev.index} className="prep-vtt-context">
                        <span>{prev.timestampDisplay}</span> · {prev.text}
                      </div>
                    ))}

                    <div className="prep-vtt-match">
                      {renderHighlightedText(hit.cue.text, query)}
                    </div>

                    {hit.after.map((next) => (
                      <div key={next.index} className="prep-vtt-context">
                        <span>{next.timestampDisplay}</span> · {next.text}
                      </div>
                    ))}
                  </button>
                );
              })}
            </div>
          )}
        </search>
      )}
    </section>
  );
}
