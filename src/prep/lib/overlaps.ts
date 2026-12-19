import {
  CORE_HOSTS,
  type HostCountEntry,
  type HostCountSummary,
  type OverlapInfo,
  type PrepClip,
  type SameHostDuplicateInfo,
  type SubmitWarningResult,
} from './types';

export const OVERLAP_WINDOW_SEC = 20;
export const SAME_HOST_DUPLICATE_WINDOW_SEC = 10;

export function isClipActive(clip: Pick<PrepClip, 'is_active' | 'is_backup'>): boolean {
  return Boolean(clip.is_active) && !Boolean(clip.is_backup);
}

/**
 * Flags clips within ±20 seconds of another clip submitted by a different person.
 */
export function computeClipOverlaps(
  clips: PrepClip[],
  windowSec = OVERLAP_WINDOW_SEC
): Map<string, OverlapInfo[]> {
  const result = new Map<string, OverlapInfo[]>();
  for (const clip of clips) {
    result.set(clip.id, []);
  }

  for (let i = 0; i < clips.length; i++) {
    const a = clips[i];
    const aName = a.submitter_name.trim().toLowerCase();
    if (!aName) continue;
    const aActive = isClipActive(a);

    for (let j = 0; j < clips.length; j++) {
      if (i === j) continue;
      const b = clips[j];
      const bName = b.submitter_name.trim().toLowerCase();
      if (!bName || aName === bName) continue;

      const diffSec = b.timestamp_sec - a.timestamp_sec;
      if (Math.abs(diffSec) > windowSec) continue;

      const bActive = isClipActive(b);
      if (!aActive && !bActive) continue;

      result.get(a.id)!.push({
        otherClipId: b.id,
        otherSubmitter: b.submitter_name,
        otherTitle: b.title,
        otherTimestampSec: b.timestamp_sec,
        diffSec,
        isBothActive: aActive && bActive,
      });
    }
  }

  for (const [, list] of result) {
    list.sort((x, y) => Math.abs(x.diffSec) - Math.abs(y.diffSec));
  }

  return result;
}

/**
 * Flags clips within ±10 seconds submitted by the same host (including backups).
 */
export function computeSameHostDuplicates(
  clips: PrepClip[],
  windowSec = SAME_HOST_DUPLICATE_WINDOW_SEC
): Map<string, SameHostDuplicateInfo[]> {
  const result = new Map<string, SameHostDuplicateInfo[]>();
  for (const clip of clips) {
    result.set(clip.id, []);
  }

  for (let i = 0; i < clips.length; i++) {
    const a = clips[i];
    const aName = a.submitter_name.trim().toLowerCase();
    if (!aName) continue;

    for (let j = 0; j < clips.length; j++) {
      if (i === j) continue;
      const b = clips[j];
      const bName = b.submitter_name.trim().toLowerCase();
      if (!bName || aName !== bName) continue;

      const diffSec = b.timestamp_sec - a.timestamp_sec;
      if (Math.abs(diffSec) > windowSec) continue;

      result.get(a.id)!.push({
        otherClipId: b.id,
        otherTitle: b.title,
        otherTimestampSec: b.timestamp_sec,
        otherIsActive: isClipActive(b),
        diffSec,
      });
    }
  }

  for (const [, list] of result) {
    list.sort((x, y) => Math.abs(x.diffSec) - Math.abs(y.diffSec));
  }

  return result;
}

/**
 * Computes pre-submit warnings:
 * - sameHostDuplicates: any existing clip (Active or Backup) by the same submitter within ±10s.
 * - activeConflictsForBackup: only when submitting a Backup clip, any existing Active clip within ±20s
 *   (excluding clips already listed in sameHostDuplicates). Active takes precedence over Backup.
 */
export function findSubmitWarnings(
  clips: PrepClip[],
  candidate: {
    submitter_name: string;
    timestamp_sec: number;
    is_backup: boolean;
  },
  options?: {
    sameHostWindowSec?: number;
    activeConflictWindowSec?: number;
  }
): SubmitWarningResult {
  const sameHostWindowSec = options?.sameHostWindowSec ?? SAME_HOST_DUPLICATE_WINDOW_SEC;
  const activeConflictWindowSec = options?.activeConflictWindowSec ?? OVERLAP_WINDOW_SEC;
  const targetName = candidate.submitter_name.trim().toLowerCase();

  const sameHostDuplicates: PrepClip[] = [];
  const sameHostIds = new Set<string>();

  if (targetName) {
    for (const clip of clips) {
      if (clip.submitter_name.trim().toLowerCase() !== targetName) continue;
      if (Math.abs(clip.timestamp_sec - candidate.timestamp_sec) <= sameHostWindowSec) {
        sameHostDuplicates.push(clip);
        sameHostIds.add(clip.id);
      }
    }
  }

  sameHostDuplicates.sort(
    (a, b) =>
      Math.abs(a.timestamp_sec - candidate.timestamp_sec) -
      Math.abs(b.timestamp_sec - candidate.timestamp_sec)
  );

  const activeConflictsForBackup: PrepClip[] = [];
  if (candidate.is_backup) {
    for (const clip of clips) {
      if (sameHostIds.has(clip.id)) continue;
      if (!isClipActive(clip)) continue;
      if (Math.abs(clip.timestamp_sec - candidate.timestamp_sec) <= activeConflictWindowSec) {
        activeConflictsForBackup.push(clip);
      }
    }

    activeConflictsForBackup.sort(
      (a, b) =>
        Math.abs(a.timestamp_sec - candidate.timestamp_sec) -
        Math.abs(b.timestamp_sec - candidate.timestamp_sec)
    );
  }

  return {
    sameHostDuplicates,
    activeConflictsForBackup,
  };
}

/**
 * Computes total active/backup counts and per-host breakdowns for summary bars.
 */
export function computeHostCounts(clips: PrepClip[], guestName?: string | null): HostCountSummary {
  const map = new Map<string, HostCountEntry>();

  for (const host of CORE_HOSTS) {
    map.set(host.toLowerCase(), {
      name: host,
      active: 0,
      backup: 0,
      total: 0,
      isCoreHost: true,
    });
  }

  if (guestName && guestName.trim()) {
    const cleanGuest = guestName.trim();
    const key = cleanGuest.toLowerCase();
    if (!map.has(key)) {
      map.set(key, {
        name: cleanGuest,
        active: 0,
        backup: 0,
        total: 0,
        isCoreHost: false,
      });
    }
  }

  let totalActive = 0;
  let totalBackup = 0;

  for (const clip of clips) {
    const cleanName = clip.submitter_name.trim() || 'Guest';
    const key = cleanName.toLowerCase();
    let entry = map.get(key);
    if (!entry) {
      entry = {
        name: cleanName,
        active: 0,
        backup: 0,
        total: 0,
        isCoreHost: false,
      };
      map.set(key, entry);
    }

    if (isClipActive(clip)) {
      entry.active += 1;
      totalActive += 1;
    } else {
      entry.backup += 1;
      totalBackup += 1;
    }
    entry.total += 1;
  }

  const orderedHosts: HostCountEntry[] = [];
  for (const core of CORE_HOSTS) {
    const entry = map.get(core.toLowerCase());
    if (entry) orderedHosts.push(entry);
  }
  for (const [, entry] of map) {
    if (
      !entry.isCoreHost &&
      (entry.total > 0 ||
        (guestName && entry.name.toLowerCase() === guestName.trim().toLowerCase()))
    ) {
      orderedHosts.push(entry);
    }
  }

  const hostParts = orderedHosts.map((h) => `${h.name}: ${h.active}`);
  const summaryLine = `Total Active: ${totalActive} | ${hostParts.join(' | ')} | Backups: ${totalBackup}`;

  return {
    totalActive,
    totalBackup,
    totalAll: clips.length,
    hosts: orderedHosts,
    summaryLine,
  };
}
