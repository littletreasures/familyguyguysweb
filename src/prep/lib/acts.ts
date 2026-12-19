import {
  CORE_HOSTS,
  GLOSSARY_TAGS,
  type ActBucket,
  type GlossaryTag,
  type ParsedObsidianCue,
  type PlotAct,
  type PrepClip,
} from './types';
import { formatTimestamp, parseTimestampToSec } from './vtt';

const DEFAULT_EPISODE_LENGTH_SEC = 1320; // 22:00 fallback when headings omit timestamps
const NO_CLIPS_PLACEHOLDER_RE = /^_No clips slotted in this act\._$/i;

const TAG_ALIAS_MAP: Record<string, GlossaryTag> = {
  'd/s/p': 'Dud/Stud/Pud',
  dsp: 'Dud/Stud/Pud',
  'dud/stud/pud': 'Dud/Stud/Pud',
  'dud stud pud': 'Dud/Stud/Pud',
  gold: "Gagger's Gold",
  "gagger's gold": "Gagger's Gold",
  'gaggers gold': "Gagger's Gold",
  gg: "Gagger's Gold",
  struct: 'Structurehead Cap',
  structure: 'Structurehead Cap',
  structurehead: 'Structurehead Cap',
  'structurehead cap': 'Structurehead Cap',
  oof: 'Oof of the Ep',
  'oof of the ep': 'Oof of the Ep',
  'oof of ep': 'Oof of the Ep',
  'gay watch': 'Stewie Gay Watch',
  gaywatch: 'Stewie Gay Watch',
  'stewie gay watch': 'Stewie Gay Watch',
  sgw: 'Stewie Gay Watch',
  lore: 'Lore',
  'fgg lore': 'Lore',
  'fg lore': 'Lore',
  continuity: 'Continuity Error',
  'continuity error': 'Continuity Error',
  cont: 'Continuity Error',
  mentat: 'Mentat Moment',
  'mentat moment': 'Mentat Moment',
  chubtext: 'Chubtext',
  chub: 'Chubtext',
  general: 'General',
  gen: 'General',
  misc: 'General',
  note: 'General',
  clip: 'General',
};

function toTitleCase(input: string): string {
  return input.toLowerCase().replace(/\b([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

/**
 * Normalizes a submitter/host name from an Obsidian cue line.
 */
export function normalizeSubmitterName(rawHost: string, fallback = 'Jason'): string {
  const trimmed = String(rawHost || '').trim();
  if (!trimmed) return fallback;

  const matchedCore = CORE_HOSTS.find((host) => host.toLowerCase() === trimmed.toLowerCase());
  if (matchedCore) return matchedCore;

  const hasLetters = /[a-zA-Z]/.test(trimmed);
  const normalized =
    hasLetters && trimmed === trimmed.toUpperCase() ? toTitleCase(trimmed) : trimmed;

  return normalized.slice(0, 60).trim() || fallback;
}

/**
 * Normalizes shorthand or compound Obsidian tags (e.g. `BACKUP / D/S/P?`, `GOLD?`, `BACKUP / LORE`)
 * into a canonical GlossaryTag, plus any unmapped sub-labels to preserve in `context_note`.
 */
export function normalizeImportedTag(rawTag: string): {
  glossaryTag: GlossaryTag;
  hideTagFromLine: boolean;
  unmappedLabels: string[];
} {
  const segments = String(rawTag || '')
    .split(/\s+\/\s+|[,;]/)
    .map((seg) => seg.trim())
    .filter(Boolean);

  let hideTagFromLine = false;
  let chosenTag: GlossaryTag | null = null;
  let sawGeneral = false;
  const unmappedLabels: string[] = [];

  for (const seg of segments) {
    const cleanKey = seg
      .replace(/\?+$/, '')
      .replace(/[’‘]/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();

    if (!cleanKey) continue;
    if (cleanKey === 'backup' || cleanKey === 'skip' || cleanKey === 'skipped') {
      continue;
    }
    if (cleanKey === 'hidden') {
      hideTagFromLine = true;
      continue;
    }

    const exactGlossary = GLOSSARY_TAGS.find((tag) => tag.toLowerCase() === cleanKey);
    const mapped = exactGlossary || TAG_ALIAS_MAP[cleanKey] || null;

    if (mapped) {
      if (mapped === 'General') {
        sawGeneral = true;
      } else if (!chosenTag) {
        chosenTag = mapped;
      }
    } else {
      unmappedLabels.push(seg.replace(/\?+$/, '').trim() || seg);
    }
  }

  return {
    glossaryTag: chosenTag || (sawGeneral ? 'General' : 'General'),
    hideTagFromLine,
    unmappedLabels,
  };
}

/**
 * Parses a single Obsidian checklist cue line such as:
 * `- [ ] 03:18 [JASON | D/S/P?] **Abner & Gladys Kravitz cutaway** — *Bewitched* spoof`
 * `- [x] 05:03 [JASON | BACKUP / LORE] **Evil Monkey debut** — First-ever appearance`
 *
 * Returns null if the line is not a timestamped checklist cue.
 */
export function parseObsidianCueLine(
  line: string,
  defaultSubmitter = 'Jason'
): ParsedObsidianCue | null {
  const cbMatch = String(line || '').match(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/);
  if (!cbMatch) return null;

  const isBackup = cbMatch[1].toLowerCase() === 'x';
  const isActive = !isBackup;
  const afterCheckbox = cbMatch[2].trim();

  const tsMatch = afterCheckbox.match(
    /^(?:\*\*|__|`)?((?:\d{1,2}:)?\d{1,3}:\d{2})(?:[.,]\d+)?(?:\*\*|__|`)?\s*(?:[-–—:]\s*)?(.*)$/
  );
  if (!tsMatch) return null;

  const timestampSec = parseTimestampToSec(tsMatch[1]);
  if (timestampSec === null) return null;

  let remainder = (tsMatch[2] || '').trim();
  let rawHost = defaultSubmitter;
  let rawTag = 'General';

  const metaMatch = remainder.match(/^\[([^\]]+)\]\s*(?:[-–—:]\s*)?(.*)$/);
  if (metaMatch) {
    const metaInner = metaMatch[1].trim();
    remainder = (metaMatch[2] || '').trim();
    const pipeIdx = metaInner.indexOf('|');
    if (pipeIdx !== -1) {
      rawHost = metaInner.slice(0, pipeIdx).trim() || defaultSubmitter;
      rawTag = metaInner.slice(pipeIdx + 1).trim() || 'General';
    } else {
      const matchesHost = CORE_HOSTS.some((h) => h.toLowerCase() === metaInner.toLowerCase());
      if (matchesHost) {
        rawHost = metaInner;
      } else {
        rawTag = metaInner;
      }
    }
  }

  let rawTitle = '';
  let rawContext = '';

  if (remainder.startsWith('**')) {
    const boldMatch = remainder.match(/^\*\*(.+?)\*\*(?:\s*[—–-]\s*(.*))?$/);
    if (boldMatch) {
      rawTitle = boldMatch[1].trim();
      rawContext = (boldMatch[2] || '').trim();
    }
  }

  if (!rawTitle) {
    const emDashParts = remainder.split(/\s+[—–]\s+/);
    if (emDashParts.length > 1) {
      rawTitle = emDashParts[0].trim();
      rawContext = emDashParts.slice(1).join(' — ').trim();
    } else {
      const hyphenParts = remainder.split(/\s+-\s+/);
      if (hyphenParts.length > 1) {
        rawTitle = hyphenParts[0].trim();
        rawContext = hyphenParts.slice(1).join(' - ').trim();
      } else {
        rawTitle = remainder;
      }
    }
  }

  const submitterName = normalizeSubmitterName(rawHost, defaultSubmitter);
  const { glossaryTag, hideTagFromLine, unmappedLabels } = normalizeImportedTag(rawTag);

  const labelPrefix = unmappedLabels.length > 0 ? `[${unmappedLabels.join(' / ')}]` : '';
  const combinedContext = [labelPrefix, rawContext].filter(Boolean).join(' ').trim();

  const title = (rawTitle.trim() || 'Untitled clip').slice(0, 140).trim() || 'Untitled clip';
  const contextNote = combinedContext.slice(0, 500).trim();

  return {
    submitter_name: submitterName,
    timestamp_sec: timestampSec,
    timestamp_display: formatTimestamp(timestampSec),
    title,
    context_note: contextNote,
    glossary_tag: glossaryTag,
    hide_tag_from_others: hideTagFromLine,
    is_active: isActive,
    is_backup: isBackup,
  };
}

function extractCuesFromBodyLines(
  bodyLines: string[],
  defaultSubmitter: string
): { rawSummaryMd: string; cleanSummaryMd: string; cues: ParsedObsidianCue[] } {
  const cues: ParsedObsidianCue[] = [];
  const keptLines: string[] = [];

  for (const line of bodyLines) {
    const parsedCue = parseObsidianCueLine(line, defaultSubmitter);
    if (parsedCue) {
      cues.push(parsedCue);
      continue;
    }
    if (NO_CLIPS_PLACEHOLDER_RE.test(line.trim())) {
      continue;
    }
    keptLines.push(line);
  }

  const rawSummaryMd = bodyLines.join('\n').trim();
  const cleanSummaryMd = keptLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { rawSummaryMd, cleanSummaryMd, cues };
}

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
 * Parses either a JSON array of PlotActs or Markdown `## Act ...` chunks into normalized PlotAct[],
 * also extracting any embedded Obsidian `- [ ]` / `- [x]` cue lines for optional import.
 */
export function parsePlotActsWithCues(
  raw: string,
  options?: { defaultSubmitter?: string }
): {
  acts: PlotAct[];
  cleanActs: PlotAct[];
  extractedCues: ParsedObsidianCue[];
  error: string | null;
} {
  const defaultSubmitter = options?.defaultSubmitter || 'Jason';
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { acts: [], cleanActs: [], extractedCues: [], error: null };
  }

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) {
        return {
          acts: [],
          cleanActs: [],
          extractedCues: [],
          error: 'Plot Acts JSON must be an array of {title, start_sec, end_sec, summary_md}.',
        };
      }

      const acts: PlotAct[] = [];
      const cleanActs: PlotAct[] = [];
      const extractedCues: ParsedObsidianCue[] = [];

      for (let i = 0; i < parsed.length; i++) {
        const item = parsed[i];
        if (!item || typeof item !== 'object') {
          return {
            acts: [],
            cleanActs: [],
            extractedCues: [],
            error: `Act #${i + 1} must be an object.`,
          };
        }
        const rec = item as Record<string, unknown>;
        const title =
          typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : `Act ${i + 1}`;
        const startSec = coerceSec(rec.start_sec);
        const endSec = coerceSec(rec.end_sec);
        if (startSec === null || endSec === null) {
          return {
            acts: [],
            cleanActs: [],
            extractedCues: [],
            error: `Act "${title}" needs valid numeric or MM:SS start_sec and end_sec values.`,
          };
        }
        const summaryRaw = typeof rec.summary_md === 'string' ? rec.summary_md : '';
        const { rawSummaryMd, cleanSummaryMd, cues } = extractCuesFromBodyLines(
          summaryRaw.replace(/\r\n?/g, '\n').split('\n'),
          defaultSubmitter
        );
        extractedCues.push(...cues);

        acts.push({
          title,
          start_sec: startSec,
          end_sec: Math.max(startSec, endSec),
          summary_md: rawSummaryMd,
        });
        cleanActs.push({
          title,
          start_sec: startSec,
          end_sec: Math.max(startSec, endSec),
          summary_md: cleanSummaryMd,
        });
      }

      acts.sort((a, b) => a.start_sec - b.start_sec);
      cleanActs.sort((a, b) => a.start_sec - b.start_sec);
      return { acts, cleanActs, extractedCues, error: null };
    } catch (err) {
      return {
        acts: [],
        cleanActs: [],
        extractedCues: [],
        error: `Invalid Plot Acts JSON: ${err instanceof Error ? err.message : 'parse error'}`,
      };
    }
  }

  // Strip optional leading YAML frontmatter when pasting a full Obsidian note
  const withoutFrontmatter = trimmed
    .replace(/\r\n?/g, '\n')
    .replace(/^---\n[\s\S]*?\n---(?:\n+|$)/, '');

  const lines = withoutFrontmatter.split('\n');
  const hasSubHeadings = lines.some((line) => /^\s*#{2,3}\s+(.+?)\s*$/.test(line));
  const headingRegex = hasSubHeadings ? /^\s*#{2,3}\s+(.+?)\s*$/ : /^\s*#{1,3}\s+(.+?)\s*$/;

  // Markdown chunk parsing: split on headings (ignoring note header/meta before first `##`)
  const rawSections: Array<{ heading: string; bodyLines: string[] }> = [];
  let current: { heading: string; bodyLines: string[] } | null = null;

  for (const line of lines) {
    const headingMatch = line.match(headingRegex);
    if (headingMatch) {
      if (current) rawSections.push(current);
      current = { heading: headingMatch[1].trim(), bodyLines: [] };
    } else if (current) {
      current.bodyLines.push(line);
    } else if (!hasSubHeadings && line.trim()) {
      current = { heading: 'Act 1', bodyLines: [line] };
    }
  }
  if (current) rawSections.push(current);

  if (rawSections.length === 0) {
    return {
      acts: [],
      cleanActs: [],
      extractedCues: [],
      error:
        'Could not detect any Act sections. Use `## Act 1 (00:00-04:15)` headings or a JSON array.',
    };
  }

  const extractedCues: ParsedObsidianCue[] = [];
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
      title = sec.heading
        .replace(rangeMatch[0], '')
        .replace(/\s*[-–—:]\s*$/, '')
        .trim();
    }

    const { rawSummaryMd, cleanSummaryMd, cues } = extractCuesFromBodyLines(
      sec.bodyLines,
      defaultSubmitter
    );
    extractedCues.push(...cues);

    return {
      title: title || `Act ${idx + 1}`,
      startSec,
      endSec,
      summaryMd: rawSummaryMd,
      cleanSummaryMd,
    };
  });

  const count = parsedSections.length;
  const sliceLen = Math.floor(DEFAULT_EPISODE_LENGTH_SEC / count);

  const acts: PlotAct[] = [];
  const cleanActs: PlotAct[] = [];

  parsedSections.forEach((sec, idx) => {
    const fallbackStart = idx * sliceLen;
    const fallbackEnd = idx === count - 1 ? DEFAULT_EPISODE_LENGTH_SEC : (idx + 1) * sliceLen;
    const startSec = sec.startSec !== null ? sec.startSec : fallbackStart;
    const endSec =
      sec.endSec !== null && sec.endSec >= startSec
        ? sec.endSec
        : sec.startSec !== null
          ? sec.startSec + sliceLen
          : fallbackEnd;

    acts.push({
      title: sec.title,
      start_sec: startSec,
      end_sec: endSec,
      summary_md: sec.summaryMd,
    });
    cleanActs.push({
      title: sec.title,
      start_sec: startSec,
      end_sec: endSec,
      summary_md: sec.cleanSummaryMd,
    });
  });

  acts.sort((a, b) => a.start_sec - b.start_sec);
  cleanActs.sort((a, b) => a.start_sec - b.start_sec);
  return { acts, cleanActs, extractedCues, error: null };
}

/**
 * Parses either a JSON array of PlotActs or Markdown `## Act ...` chunks into normalized PlotAct[].
 */
export function parsePlotActsInput(raw: string): { acts: PlotAct[]; error: string | null } {
  const { acts, error } = parsePlotActsWithCues(raw);
  return { acts, error };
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
    const maxSec = sortedClips.reduce(
      (m, c) => Math.max(m, c.timestamp_sec),
      DEFAULT_EPISODE_LENGTH_SEC
    );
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
        const effectiveEnd = nextAct
          ? Math.max(act.end_sec, nextAct.start_sec)
          : Number.POSITIVE_INFINITY;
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
