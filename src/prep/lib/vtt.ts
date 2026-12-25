import type { SelectedTranscriptCue, VttCue, VttSearchResult } from './types';

export const TRANSCRIPT_LEAD_IN_SEC = 7;

/**
 * Shifts a transcript cue start timestamp earlier by `leadInSec` seconds (default 7s)
 * so selected clips include setup context, clamped at 0.
 */
export function getLeadInTimestampSec(
  startSec: number,
  leadInSec = TRANSCRIPT_LEAD_IN_SEC
): number {
  if (!Number.isFinite(startSec) || startSec <= 0) return 0;
  const offset = Number.isFinite(leadInSec) && leadInSec > 0 ? Math.floor(leadInSec) : 0;
  return Math.max(0, Math.floor(startSec) - offset);
}

/**
 * Builds the selection payload when a user picks a transcript match,
 * shifting the clip timestamp earlier by `leadInSec` seconds (clamped at 00:00).
 */
export function buildSelectedTranscriptCue(
  hit: VttSearchResult,
  leadInSec = TRANSCRIPT_LEAD_IN_SEC
): SelectedTranscriptCue {
  const timestampSec = getLeadInTimestampSec(hit.cue.startSec, leadInSec);
  return {
    timestampSec,
    timestampDisplay: formatTimestamp(timestampSec),
    suggestedTitle: hit.suggestedTitle,
    matchedLine: hit.cue.text,
  };
}

/**
 * Formats non-negative integer seconds as zero-padded MM:SS (or H:MM:SS if >= 3600).
 */
export function formatTimestamp(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Parses a timestamp string (`MM:SS`, `M:SS`, `HH:MM:SS`, optional `.mmm`/`,mmm`) into seconds.
 * Returns null if invalid.
 */
export function parseTimestampToSec(input: string): number | null {
  const trimmed = String(input || '').trim();
  if (!trimmed) return null;

  const match = trimmed.match(/^(?:(\d{1,2}):)?(\d{1,3}):(\d{2})(?:[.,]\d+)?$/);
  if (!match) return null;

  const hours = match[1] ? Number.parseInt(match[1], 10) : 0;
  const minutes = Number.parseInt(match[2], 10);
  const seconds = Number.parseInt(match[3], 10);

  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) {
    return null;
  }
  if (seconds < 0 || seconds >= 60) return null;
  if (match[1] && (minutes < 0 || minutes >= 60)) return null;
  if (hours < 0 || minutes < 0) return null;

  return hours * 3600 + minutes * 60 + seconds;
}

function decodeBasicEntities(text: string): string {
  return text
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ');
}

function cleanCueLineText(lines: string[]): string {
  const joined = lines
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ');
  const stripped = joined.replace(/<[^>]+>/g, '');
  return decodeBasicEntities(stripped).replace(/\s+/g, ' ').trim();
}

const VTT_TIME_RANGE_RE =
  /^\s*((?:\d{1,2}:)?\d{1,3}:\d{2}(?:[.,]\d+)?)\s*-->\s*((?:\d{1,2}:)?\d{1,3}:\d{2}(?:[.,]\d+)?)(?:\s+.*)?$/;

/**
 * Parses WebVTT (and SRT-formatted timestamps) into clean sequential cue entries.
 */
export function parseVtt(raw: string): VttCue[] {
  const normalized = String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');

  if (!normalized.trim()) return [];

  const blocks = normalized.split(/\n{2,}/);
  const cues: VttCue[] = [];

  for (const block of blocks) {
    const rawLines = block.split('\n').map((l) => l.trimEnd());
    const nonEmpty = rawLines.filter((l) => l.trim().length > 0);
    if (nonEmpty.length === 0) continue;

    const first = nonEmpty[0].trim();
    if (
      first.startsWith('WEBVTT') ||
      first.startsWith('NOTE') ||
      first.startsWith('STYLE') ||
      first.startsWith('REGION')
    ) {
      continue;
    }

    let timeLineIdx = -1;
    let timeMatch: RegExpMatchArray | null = null;
    for (let i = 0; i < Math.min(2, nonEmpty.length); i++) {
      const m = nonEmpty[i].match(VTT_TIME_RANGE_RE);
      if (m) {
        timeLineIdx = i;
        timeMatch = m;
        break;
      }
    }

    if (timeLineIdx === -1 || !timeMatch) continue;

    const startSec = parseTimestampToSec(timeMatch[1]);
    const endSec = parseTimestampToSec(timeMatch[2]);
    if (startSec === null) continue;

    const textLines = nonEmpty.slice(timeLineIdx + 1);
    const text = cleanCueLineText(textLines);
    if (!text) continue;

    cues.push({
      index: cues.length,
      startSec,
      endSec: endSec !== null && endSec >= startSec ? endSec : startSec,
      timestampDisplay: formatTimestamp(startSec),
      text,
    });
  }

  return cues;
}

/**
 * Builds a concise editable clip title from a transcript line.
 */
export function buildSuggestedTitle(text: string, maxLength = 56): string {
  let clean = String(text || '')
    .replace(/^(?:>>\s*|-\s*)/, '')
    .replace(/^\[[^\]]+\]\s*/, '')
    .replace(/^[A-Za-z0-9_ .'-]{1,24}:\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!clean) return 'Funny moment';
  if (clean.length <= maxLength) return clean;

  const sliced = clean.slice(0, maxLength);
  const lastSpace = sliced.lastIndexOf(' ');
  const cutoff = lastSpace >= Math.floor(maxLength * 0.5) ? sliced.slice(0, lastSpace) : sliced;
  return `${cutoff.replace(/[,.;:!?-]+$/, '').trim()}…`;
}

/**
 * Searches parsed VTT cues client-side, returning matches with ±2 surrounding cues for context.
 */
export function searchVttCues(cues: VttCue[], query: string, limit = 40): VttSearchResult[] {
  const cleanQuery = String(query || '')
    .trim()
    .toLowerCase();
  if (!cleanQuery || cues.length === 0) return [];

  const tokens = cleanQuery.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const results: VttSearchResult[] = [];

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const haystack = cue.text.toLowerCase();

    const exactIdx = haystack.indexOf(cleanQuery);
    const hasAllTokens = tokens.every((tok) => haystack.includes(tok));
    if (exactIdx === -1 && !hasAllTokens) continue;

    let score = 0;
    if (exactIdx !== -1) {
      score += 100;
    } else {
      score += 40;
    }
    if (tokens.some((tok) => new RegExp(`\\b${escapeRegExp(tok)}\\b`, 'i').test(cue.text))) {
      score += 15;
    }

    const before = cues.slice(Math.max(0, i - 2), i);
    const after = cues.slice(i + 1, Math.min(cues.length, i + 3));

    results.push({
      cue,
      before,
      after,
      suggestedTitle: buildSuggestedTitle(cue.text),
      score,
    });
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.cue.startSec - b.cue.startSec;
  });

  return results.slice(0, limit);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
