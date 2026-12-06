import { slotClipsIntoActs } from './acts';
import { computeHostCounts, isClipActive } from './overlaps';
import type { PrepClip, PrepEpisode } from './types';
import { formatTimestamp } from './vtt';

export interface ExportOptions {
  revealHiddenTags?: boolean;
}

/**
 * Formats a single clip line using Obsidian-inverted polarity matching fgg_cue_player_v3_0.html:
 * - `[ ]` = Active cue that runs during recording
 * - `[x]` = Skipped / Backup cue kept for context
 *
 * Line shape: `- [ ] MM:SS [HOST | TAG] **Title** — Context note`
 * (omits ` — Context note` if context_note is empty).
 */
export function formatCueLine(clip: PrepClip, options: ExportOptions = {}): string {
  const active = isClipActive(clip);
  const checkbox = active ? '[ ]' : '[x]';
  const time = formatTimestamp(clip.timestamp_sec);
  const host = clip.submitter_name.trim().toUpperCase() || 'HOST';
  const tag =
    clip.hide_tag_from_others && !options.revealHiddenTags
      ? 'HIDDEN'
      : clip.glossary_tag.trim() || 'General';
  const title = clip.title.trim();
  const context = clip.context_note.trim();
  const suffix = context ? ` — ${context}` : '';

  return `- ${checkbox} ${time} [${host} | ${tag}] **${title}**${suffix}`;
}

/**
 * Generates the full Obsidian Markdown episode prep note with YAML frontmatter,
 * the 5 Act plot summaries, and interleaved `- [ ]` (active) / `- [x]` (backup) cue lines.
 */
export function buildObsidianNote(
  episode: PrepEpisode,
  clips: PrepClip[],
  options: ExportOptions = {}
): string {
  const counts = computeHostCounts(clips, episode.guest_name);
  const buckets = slotClipsIntoActs(clips, episode.plot_acts_json);

  const lines: string[] = [
    '---',
    `code: ${episode.code}`,
    `title: "${episode.title.replace(/"/g, '\\"')}"`,
    ...(episode.air_date ? [`air_date: "${episode.air_date}"`] : []),
    ...(episode.writers ? [`writers: "${episode.writers.replace(/"/g, '\\"')}"`] : []),
    ...(episode.recording_at ? [`recording_at: "${episode.recording_at}"`] : []),
    ...(episode.guest_name ? [`guest: "${episode.guest_name.replace(/"/g, '\\"')}"`] : []),
    `status: ${episode.status}`,
    `active_clips: ${counts.totalActive}`,
    `backup_clips: ${counts.totalBackup}`,
    'tags:',
    '  - fgg-prep',
    '  - podcast-notes',
    '---',
    '',
    `# ${episode.code} — ${episode.title}`,
    '',
  ];

  const metaParts: string[] = [];
  if (episode.air_date) metaParts.push(`**Air Date:** ${episode.air_date}`);
  if (episode.writers) metaParts.push(`**Writers:** ${episode.writers}`);
  if (episode.guest_name) metaParts.push(`**Guest:** ${episode.guest_name}`);
  if (metaParts.length > 0) {
    lines.push(metaParts.join(' · '));
    lines.push('');
  }

  lines.push(`> ${counts.summaryLine}`);
  lines.push('');

  for (const bucket of buckets) {
    const range = `(${formatTimestamp(bucket.act.start_sec)}–${formatTimestamp(bucket.act.end_sec)})`;
    lines.push(`## ${bucket.act.title} ${range}`);
    lines.push('');
    if (bucket.act.summary_md.trim()) {
      lines.push(bucket.act.summary_md.trim());
      lines.push('');
    }
    if (bucket.clips.length > 0) {
      for (const clip of bucket.clips) {
        lines.push(formatCueLine(clip, options));
      }
      lines.push('');
    } else {
      lines.push('_No clips slotted in this act._');
      lines.push('');
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}

/**
 * Generates the exact Cue Player Block ready for `fgg_cue_player_v3_0.html`
 * (including `## Act` dividers and `[ ]` active / `[x]` backup cue lines).
 */
export function buildCuePlayerBlock(
  episode: PrepEpisode,
  clips: PrepClip[],
  options: ExportOptions = {}
): string {
  const buckets = slotClipsIntoActs(clips, episode.plot_acts_json);
  const lines: string[] = [];

  for (const bucket of buckets) {
    if (bucket.clips.length === 0) continue;
    lines.push(`## ${bucket.act.title}`);
    for (const clip of bucket.clips) {
      lines.push(formatCueLine(clip, options));
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}
