import type { ActBucket, PlotAct, PrepClip } from './types';
import { formatTimestamp, parseTimestampToSec } from './vtt';

const DEFAULT_EPISODE_LENGTH_SEC = 1320; // 22:00 fallback when headings omit timestamps

function coerceSec(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return Math.floor(val);
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
    return parseTimestampToSec(trimmed);
  }
  return null;
}

/**
 * Parses either a JSON array of PlotActs or Markdown `## Act ...` chunks into normalized PlotAct[].
 */
export function parsePlotActsInput(raw: string): { acts: PlotAct[]; error: string | null } {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { acts: [], error: null };
  }

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) {
        return { acts: [], error: 'Plot Acts JSON must be an array of {title, start_sec, end_sec, summary_md}.' };
      }

      const acts: PlotAct[] = [];
      for (let i = 0; i < parsed.length; i++) {
        const item = parsed[i];
        if (!item || typeof item !== 'object') {
          return { acts: [], error: `Act #${i + 1} must be an object.` };
        }
        const rec = item as Record<string, unknown>;
        const title = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : `Act ${i + 1}`;
        const startSec = coerceSec(rec.start_sec);
        const endSec = coerceSec(rec.end_sec);
        if (startSec === null || endSec === null) {
          return {
            acts: [],
            error: `Act "${title}" needs valid numeric or MM:SS start_sec and end_sec values.`,
          };
        }
        const summaryMd = typeof rec.summary_md === 'string' ? rec.summary_md.trim() : '';
        acts.push({
          title,
          start_sec: startSec,
          end_sec: Math.max(startSec, endSec),
          summary_md: summaryMd,
        });
      }

      acts.sort((a, b) => a.start_sec - b.start_sec);
      return { acts, error: null };
    } catch (err) {
      return {
        acts: [],
        error: `Invalid Plot Acts JSON: ${err instanceof Error ? err.message : 'parse error'}`,
      };
    }
  }

  // Markdown chunk parsing: split on `## ...` headings
  const lines = trimmed.replace(/\r\n?/g, '\n').split('\n');
  const rawSections: Array<{ heading: string; bodyLines: string[] }> = [];
  let current: { heading: string; bodyLines: string[] } | null = null;

  for (const line of lines) {
    const headingMatch = line.match(/^\s*#{1,3}\s+(.+?)\s*$/);
    if (headingMatch) {
      if (current) rawSections.push(current);
      current = { heading: headingMatch[1].trim(), bodyLines: [] };
    } else if (current) {
      current.bodyLines.push(line);
    } else if (line.trim()) {
      current = { heading: 'Act 1', bodyLines: [line] };
    }
  }
  if (current) rawSections.push(current);

  if (rawSections.length === 0) {
    return {
      acts: [],
      error: 'Could not detect any Act sections. Use `## Act 1 (00:00-04:15)` headings or a JSON array.',
    };
  }

  const parsedSections = rawSections.map((sec, idx) => {
    // Match trailing or inline time range like `(00:00-04:15)` or `(0:00 - 4:15)` or `[04:15–08:30]`
    const rangeMatch = sec.heading.match(
      /[(\[]\s*((?:\d{1,2}:)?\d{1,3}:\d{2})\s*[-–—]+\s*((?:\d{1,2}:)?\d{1,3}:\d{2})\s*[)\]]/
    );
    let title = sec.heading;
    let startSec: number | null = null;
    let endSec: number | null = null;

    if (rangeMatch) {
      startSec = parseTimestampToSec(rangeMatch[1]);
      endSec = parseTimestampToSec(rangeMatch[2]);
      title = sec.heading.replace(rangeMatch[0], '').replace(/\s*[-–—:]\s*$/, '').trim();
    }

    return {
      title: title || `Act ${idx + 1}`,
      startSec,
      endSec,
      summaryMd: sec.bodyLines.join('\n').trim(),
    };
  });

  const count = parsedSections.length;
  const sliceLen = Math.floor(DEFAULT_EPISODE_LENGTH_SEC / count);

  const acts: PlotAct[] = parsedSections.map((sec, idx) => {
    const fallbackStart = idx * sliceLen;
    const fallbackEnd = idx === count - 1 ? DEFAULT_EPISODE_LENGTH_SEC : (idx + 1) * sliceLen;
    const startSec = sec.startSec !== null ? sec.startSec : fallbackStart;
    const endSec =
      sec.endSec !== null && sec.endSec >= startSec
        ? sec.endSec
        : sec.startSec !== null
          ? sec.startSec + sliceLen
          : fallbackEnd;

    return {
      title: sec.title,
      start_sec: startSec,
      end_sec: endSec,
      summary_md: sec.summaryMd,
    };
  });

  acts.sort((a, b) => a.start_sec - b.start_sec);
  return { acts, error: null };
}

/**
 * Formats PlotAct[] back into Markdown chunks for editing in the Episode Setup panel.
 */
export function formatPlotActsAsMarkdown(acts: PlotAct[]): string {
  if (!Array.isArray(acts) || acts.length === 0) return '';
  return acts
    .map((act) => {
      const range = `(${formatTimestamp(act.start_sec)}-${formatTimestamp(act.end_sec)})`;
      const header = `## ${act.title} ${range}`;
      return act.summary_md ? `${header}\n${act.summary_md}` : header;
    })
    .join('\n\n');
}

/**
 * Chronologically sorts clips and assigns each clip to its matching plot Act chunk.
 */
export function slotClipsIntoActs(clips: PrepClip[], acts: PlotAct[]): ActBucket[] {
  const sortedClips = [...clips].sort((a, b) => {
    if (a.timestamp_sec !== b.timestamp_sec) return a.timestamp_sec - b.timestamp_sec;
    return String(a.created_at || '').localeCompare(String(b.created_at || ''));
  });

  if (!Array.isArray(acts) || acts.length === 0) {
    const maxSec = sortedClips.reduce((m, c) => Math.max(m, c.timestamp_sec), DEFAULT_EPISODE_LENGTH_SEC);
    return [
      {
        actIndex: 0,
        act: {
          title: 'Episode Run-of-Show',
          start_sec: 0,
          end_sec: maxSec,
          summary_md: '',
        },
        clips: sortedClips,
      },
    ];
  }

  const orderedActs = [...acts].sort((a, b) => a.start_sec - b.start_sec);
  const buckets: ActBucket[] = orderedActs.map((act, idx) => ({
    actIndex: idx,
    act,
    clips: [],
  }));

  for (const clip of sortedClips) {
    const t = clip.timestamp_sec;
    let targetIdx = orderedActs.length - 1;

    if (t < orderedActs[0].start_sec) {
      targetIdx = 0;
    } else {
      for (let i = 0; i < orderedActs.length; i++) {
        const act = orderedActs[i];
        const nextAct = orderedActs[i + 1];
        const effectiveEnd = nextAct ? Math.max(act.end_sec, nextAct.start_sec) : Number.POSITIVE_INFINITY;
        if (t >= act.start_sec && t < effectiveEnd) {
          targetIdx = i;
          break;
        }
        // Handle exact end_sec if there is a gap before the next act
        if (t >= act.start_sec && t <= act.end_sec && (!nextAct || t < nextAct.start_sec)) {
          targetIdx = i;
          break;
        }
      }
    }

    buckets[targetIdx].clips.push(clip);
  }

  return buckets;
}
