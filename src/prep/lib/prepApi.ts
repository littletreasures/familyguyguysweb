import { supabase } from '../../reviews/lib/supabase.ts';
import type { PlotAct, PrepClip, PrepClipInput, PrepEpisode, PrepEpisodeInput } from './types';

export type PrepErrorCode =
  | 'NO_SUPABASE'
  | 'SCHEMA_MISSING'
  | 'INVALID_PIN'
  | 'NOT_FOUND'
  | 'EPISODE_CLOSED'
  | 'CLIP_LIMIT'
  | 'REQUEST_FAILED';

export interface PinVerifyResult {
  ok: boolean;
  reason?: 'not_configured' | 'locked' | 'invalid';
  lockedUntil?: string | null;
  attemptsRemaining?: number | null;
  sessionToken?: string | null;
  expiresAt?: string | null;
}

export class PrepApiError extends Error {
  code: PrepErrorCode;

  constructor(message: string, code: PrepErrorCode) {
    super(message);
    this.name = 'PrepApiError';
    this.code = code;
  }
}

function getClient() {
  if (!supabase) {
    throw new PrepApiError(
      'Supabase client is not configured (missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY).',
      'NO_SUPABASE'
    );
  }
  return supabase;
}

function mapSupabaseError(err: { code?: string; message?: string } | null): PrepApiError {
  const rawCode = err?.code || '';
  const msg = err?.message || 'Supabase request failed.';
  if (
    rawCode === '42P01' ||
    rawCode === 'PGRST205' ||
    rawCode === 'PGRST202' ||
    /relation .* does not exist/i.test(msg) ||
    /could not find the function/i.test(msg)
  ) {
    return new PrepApiError(
      'FGG Prep database tables/RPCs are not created yet. Run src/scripts/create_fgg_prep.sql in Supabase SQL Editor.',
      'SCHEMA_MISSING'
    );
  }
  if (/submissions are closed/i.test(msg)) {
    return new PrepApiError('Submissions are closed for this episode.', 'EPISODE_CLOSED');
  }
  if (rawCode === '54000' || /clip limit reached/i.test(msg)) {
    return new PrepApiError('Clip limit reached for this episode.', 'CLIP_LIMIT');
  }
  if (rawCode === '42501' || /invalid( or expired)? host session/i.test(msg)) {
    return new PrepApiError('Host session expired or invalid. Please unlock again.', 'INVALID_PIN');
  }
  if (/invalid( or locked)? host pin/i.test(msg)) {
    return new PrepApiError('Invalid or locked Host passphrase/PIN.', 'INVALID_PIN');
  }
  if (rawCode === 'P0002' || /not found/i.test(msg)) {
    return new PrepApiError('Record not found.', 'NOT_FOUND');
  }
  return new PrepApiError(msg, 'REQUEST_FAILED');
}

function normalizeEpisode(row: Record<string, unknown>): PrepEpisode {
  const rawActs = Array.isArray(row.plot_acts_json) ? row.plot_acts_json : [];
  const plotActs: PlotAct[] = rawActs
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => ({
      title:
        typeof item.title === 'string' && item.title.trim() ? item.title.trim() : `Act ${idx + 1}`,
      start_sec: typeof item.start_sec === 'number' ? item.start_sec : 0,
      end_sec: typeof item.end_sec === 'number' ? item.end_sec : 0,
      summary_md: typeof item.summary_md === 'string' ? item.summary_md : '',
    }));

  return {
    id: String(row.id || ''),
    code: String(row.code || ''),
    title: String(row.title || ''),
    air_date: typeof row.air_date === 'string' ? row.air_date : null,
    writers: typeof row.writers === 'string' ? row.writers : null,
    recording_at: typeof row.recording_at === 'string' ? row.recording_at : null,
    imessage_chat_key:
      typeof row.imessage_chat_key === 'string' ? row.imessage_chat_key : 'default',
    guest_name: typeof row.guest_name === 'string' ? row.guest_name : null,
    vtt_raw: typeof row.vtt_raw === 'string' ? row.vtt_raw : '',
    plot_acts_json: plotActs,
    status: (typeof row.status === 'string' ? row.status : 'open') as PrepEpisode['status'],
    created_at: typeof row.created_at === 'string' ? row.created_at : undefined,
    updated_at: typeof row.updated_at === 'string' ? row.updated_at : undefined,
  };
}

function normalizeClip(row: Record<string, unknown>): PrepClip {
  return {
    id: String(row.id || ''),
    episode_id: String(row.episode_id || ''),
    submitter_name: String(row.submitter_name || ''),
    timestamp_sec: typeof row.timestamp_sec === 'number' ? row.timestamp_sec : 0,
    timestamp_display: String(row.timestamp_display || '00:00'),
    title: String(row.title || ''),
    context_note: typeof row.context_note === 'string' ? row.context_note : '',
    glossary_tag: typeof row.glossary_tag === 'string' ? row.glossary_tag : 'General',
    hide_tag_from_others: Boolean(row.hide_tag_from_others),
    is_active: row.is_active !== false,
    is_backup: Boolean(row.is_backup),
    created_at: typeof row.created_at === 'string' ? row.created_at : new Date().toISOString(),
  };
}

export async function listPrepEpisodes(sessionToken: string): Promise<PrepEpisode[]> {
  const client = getClient();
  const { data, error } = await client.rpc('prep_list_episodes', {
    p_session_token: sessionToken.trim(),
  });

  if (error) throw mapSupabaseError(error);
  const rows = Array.isArray(data) ? data : [];
  return rows.map((row) => normalizeEpisode(row as Record<string, unknown>));
}

export async function getPrepEpisodeByCode(code: string): Promise<PrepEpisode | null> {
  const client = getClient();
  const cleanCode = code.trim().toUpperCase();
  if (!cleanCode) return null;

  const { data, error } = await client.rpc('prep_get_episode', {
    p_code: cleanCode,
  });

  if (error) throw mapSupabaseError(error);
  const rows = Array.isArray(data) ? data : data ? [data] : [];
  if (rows.length === 0) return null;
  return normalizeEpisode(rows[0] as Record<string, unknown>);
}

export async function listPrepClips(
  episodeId: string,
  options?: { sessionToken?: string | null; pin?: string | null; revealHidden?: boolean }
): Promise<PrepClip[]> {
  const client = getClient();
  const revealHidden = Boolean(options?.revealHidden);
  const token = (options?.sessionToken ?? options?.pin)?.trim() || null;
  const { data, error } = await client.rpc('prep_list_clips', {
    p_episode_id: episodeId,
    p_session_token: revealHidden ? token : null,
    p_reveal_hidden: revealHidden,
  });

  if (error) throw mapSupabaseError(error);
  const rows = Array.isArray(data) ? data : [];
  return rows.map((row) => normalizeClip(row as Record<string, unknown>));
}

export async function createPrepClip(input: PrepClipInput): Promise<PrepClip> {
  const client = getClient();
  const { data, error } = await client.rpc('prep_create_clip', {
    p_episode_id: input.episode_id,
    p_submitter_name: input.submitter_name.trim(),
    p_timestamp_sec: Math.max(0, Math.floor(input.timestamp_sec)),
    p_timestamp_display: input.timestamp_display.trim(),
    p_title: input.title.trim(),
    p_context_note: (input.context_note || '').trim(),
    p_glossary_tag: input.glossary_tag || 'General',
    p_hide_tag_from_others: Boolean(input.hide_tag_from_others),
    p_is_active: input.is_backup ? false : input.is_active !== false,
    p_is_backup: Boolean(input.is_backup),
  });

  if (error) throw mapSupabaseError(error);
  return normalizeClip(data as Record<string, unknown>);
}

export async function verifyHostPin(pin: string): Promise<PinVerifyResult> {
  const client = getClient();
  const { data, error } = await client.rpc('prep_verify_pin', { p_pin: pin.trim() });
  if (error) throw mapSupabaseError(error);

  if (typeof data === 'boolean') {
    return data ? { ok: true } : { ok: false, reason: 'invalid' };
  }

  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    const ok = Boolean(rec.ok);
    const reason =
      rec.reason === 'not_configured' || rec.reason === 'locked' || rec.reason === 'invalid'
        ? rec.reason
        : undefined;
    return {
      ok,
      reason,
      lockedUntil: typeof rec.locked_until === 'string' ? rec.locked_until : null,
      attemptsRemaining: typeof rec.attempts_remaining === 'number' ? rec.attempts_remaining : null,
      sessionToken: typeof rec.session_token === 'string' ? rec.session_token : null,
      expiresAt: typeof rec.expires_at === 'string' ? rec.expires_at : null,
    };
  }

  return { ok: false, reason: 'invalid' };
}

export async function validateHostSession(sessionToken: string): Promise<boolean> {
  const client = getClient();
  const trimmed = sessionToken.trim();
  if (!trimmed) return false;
  const { data, error } = await client.rpc('prep_validate_session', { p_token: trimmed });
  if (error) throw mapSupabaseError(error);
  return Boolean(data);
}

export async function revokeHostSession(sessionToken: string): Promise<boolean> {
  const client = getClient();
  const trimmed = sessionToken.trim();
  if (!trimmed) return false;
  const { data, error } = await client.rpc('prep_revoke_session', { p_token: trimmed });
  if (error) throw mapSupabaseError(error);
  return Boolean(data);
}

export async function upsertPrepEpisode(
  sessionToken: string,
  input: PrepEpisodeInput
): Promise<PrepEpisode> {
  const client = getClient();
  const { data, error } = await client.rpc('prep_upsert_episode', {
    p_session_token: sessionToken.trim(),
    p_id: input.id || null,
    p_code: input.code.trim().toUpperCase(),
    p_title: input.title.trim(),
    p_air_date: input.air_date?.trim() || null,
    p_writers: input.writers?.trim() || null,
    p_recording_at: input.recording_at || null,
    p_imessage_chat_key: input.imessage_chat_key?.trim() || 'default',
    p_guest_name: input.guest_name?.trim() || null,
    p_vtt_raw: input.vtt_raw || '',
    p_plot_acts_json: input.plot_acts_json || [],
    p_status: input.status || 'open',
  });

  if (error) throw mapSupabaseError(error);
  return normalizeEpisode(data as Record<string, unknown>);
}

export async function deletePrepEpisode(sessionToken: string, id: string): Promise<boolean> {
  const client = getClient();
  const { data, error } = await client.rpc('prep_delete_episode', {
    p_session_token: sessionToken.trim(),
    p_id: id,
  });

  if (error) throw mapSupabaseError(error);
  return Boolean(data);
}

export async function setPrepClipStatus(
  sessionToken: string,
  clipId: string,
  isActive: boolean,
  isBackup: boolean
): Promise<PrepClip> {
  const client = getClient();
  const { data, error } = await client.rpc('prep_set_clip_status', {
    p_session_token: sessionToken.trim(),
    p_clip_id: clipId,
    p_is_active: isActive,
    p_is_backup: isBackup,
  });

  if (error) throw mapSupabaseError(error);
  return normalizeClip(data as Record<string, unknown>);
}

export async function updatePrepClip(
  sessionToken: string,
  clipId: string,
  patch: {
    timestamp_sec: number;
    timestamp_display: string;
    title: string;
    context_note: string;
    glossary_tag: string;
    hide_tag_from_others: boolean;
    is_active: boolean;
    is_backup: boolean;
  }
): Promise<PrepClip> {
  const client = getClient();
  const { data, error } = await client.rpc('prep_update_clip', {
    p_session_token: sessionToken.trim(),
    p_clip_id: clipId,
    p_timestamp_sec: patch.timestamp_sec,
    p_timestamp_display: patch.timestamp_display,
    p_title: patch.title,
    p_context_note: patch.context_note,
    p_glossary_tag: patch.glossary_tag,
    p_hide_tag_from_others: patch.hide_tag_from_others,
    p_is_active: patch.is_active,
    p_is_backup: patch.is_backup,
  });

  if (error) throw mapSupabaseError(error);
  return normalizeClip(data as Record<string, unknown>);
}

export async function deletePrepClip(sessionToken: string, clipId: string): Promise<boolean> {
  const client = getClient();
  const { data, error } = await client.rpc('prep_delete_clip', {
    p_session_token: sessionToken.trim(),
    p_clip_id: clipId,
  });

  if (error) throw mapSupabaseError(error);
  return Boolean(data);
}
