import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockRpc = vi.fn();

vi.mock('../src/reviews/lib/supabase.ts', () => ({
  supabase: {
    rpc: (...args: unknown[]) => mockRpc(...args),
  },
}));

import {
  PrepApiError,
  createPrepClip,
  getPrepEpisodeByCode,
  listPrepClips,
  listPrepEpisodes,
  revokeHostSession,
  validateHostSession,
  verifyHostPin,
} from '../src/prep/lib/prepApi';

describe('prepApi RPC Client & Error Mapping', () => {
  beforeEach(() => {
    mockRpc.mockReset();
  });

  it('verifyHostPin parses ok, invalid, locked, and not_configured responses', async () => {
    mockRpc.mockResolvedValueOnce({
      data: { ok: true, session_token: 'tok-abc', expires_at: '2027-01-03T19:00:00Z' },
      error: null,
    });
    expect(await verifyHostPin('secret-phrase')).toEqual({
      ok: true,
      reason: undefined,
      lockedUntil: null,
      attemptsRemaining: null,
      sessionToken: 'tok-abc',
      expiresAt: '2027-01-03T19:00:00Z',
    });
    expect(mockRpc).toHaveBeenCalledWith('prep_verify_pin', { p_pin: 'secret-phrase' });

    mockRpc.mockResolvedValueOnce({
      data: { ok: false, reason: 'invalid', attempts_remaining: 3, locked_until: null },
      error: null,
    });
    expect(await verifyHostPin('wrong')).toEqual({
      ok: false,
      reason: 'invalid',
      attemptsRemaining: 3,
      lockedUntil: null,
      sessionToken: null,
      expiresAt: null,
    });

    mockRpc.mockResolvedValueOnce({
      data: {
        ok: false,
        reason: 'locked',
        attempts_remaining: 0,
        locked_until: '2026-12-06T19:00:00Z',
      },
      error: null,
    });
    expect(await verifyHostPin('wrong')).toEqual({
      ok: false,
      reason: 'locked',
      attemptsRemaining: 0,
      lockedUntil: '2026-12-06T19:00:00Z',
      sessionToken: null,
      expiresAt: null,
    });

    mockRpc.mockResolvedValueOnce({
      data: { ok: false, reason: 'not_configured' },
      error: null,
    });
    expect(await verifyHostPin('anything')).toEqual({
      ok: false,
      reason: 'not_configured',
      attemptsRemaining: null,
      lockedUntil: null,
      sessionToken: null,
      expiresAt: null,
    });
  });

  it('validateHostSession and revokeHostSession call session RPCs', async () => {
    mockRpc.mockResolvedValueOnce({ data: true, error: null });
    expect(await validateHostSession('tok-abc')).toBe(true);
    expect(mockRpc).toHaveBeenCalledWith('prep_validate_session', { p_token: 'tok-abc' });

    mockRpc.mockResolvedValueOnce({ data: true, error: null });
    expect(await revokeHostSession('tok-abc')).toBe(true);
    expect(mockRpc).toHaveBeenCalledWith('prep_revoke_session', { p_token: 'tok-abc' });
  });

  it('listPrepEpisodes and getPrepEpisodeByCode invoke RPCs without direct table selects', async () => {
    mockRpc.mockResolvedValueOnce({
      data: [{ id: 'ep-1', code: 'S02E15', title: 'Dammit Janet!', plot_acts_json: [] }],
      error: null,
    });
    const list = await listPrepEpisodes('tok-abc');
    expect(mockRpc).toHaveBeenCalledWith('prep_list_episodes', { p_session_token: 'tok-abc' });
    expect(list).toHaveLength(1);
    expect(list[0].code).toBe('S02E15');

    mockRpc.mockResolvedValueOnce({
      data: [{ id: 'ep-1', code: 'S02E15', title: 'Dammit Janet!', plot_acts_json: [] }],
      error: null,
    });
    const single = await getPrepEpisodeByCode('s02e15');
    expect(mockRpc).toHaveBeenCalledWith('prep_get_episode', { p_code: 'S02E15' });
    expect(single?.id).toBe('ep-1');
  });

  it('listPrepClips omits p_session_token unless revealHidden is true', async () => {
    mockRpc.mockResolvedValueOnce({ data: [], error: null });
    await listPrepClips('ep-1', { sessionToken: 'tok-abc', revealHidden: false });
    expect(mockRpc).toHaveBeenCalledWith('prep_list_clips', {
      p_episode_id: 'ep-1',
      p_session_token: null,
      p_reveal_hidden: false,
    });

    mockRpc.mockResolvedValueOnce({ data: [], error: null });
    await listPrepClips('ep-1', { sessionToken: 'tok-abc', revealHidden: true });
    expect(mockRpc).toHaveBeenCalledWith('prep_list_clips', {
      p_episode_id: 'ep-1',
      p_session_token: 'tok-abc',
      p_reveal_hidden: true,
    });
  });

  it('createPrepClip maps closed-episode, clip-limit, and missing-schema errors cleanly', async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: '42501', message: 'Submissions are closed for this episode' },
    });
    await expect(
      createPrepClip({
        episode_id: 'ep-1',
        submitter_name: 'Jason',
        timestamp_sec: 120,
        timestamp_display: '02:00',
        title: 'Test clip',
      })
    ).rejects.toMatchObject({ code: 'EPISODE_CLOSED' } satisfies Partial<PrepApiError>);

    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: '54000', message: 'Clip limit reached for this episode' },
    });
    await expect(
      createPrepClip({
        episode_id: 'ep-1',
        submitter_name: 'Jason',
        timestamp_sec: 120,
        timestamp_display: '02:00',
        title: 'Test clip',
      })
    ).rejects.toMatchObject({ code: 'CLIP_LIMIT' } satisfies Partial<PrepApiError>);

    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function public.prep_create_clip' },
    });
    await expect(
      createPrepClip({
        episode_id: 'ep-1',
        submitter_name: 'Jason',
        timestamp_sec: 120,
        timestamp_display: '02:00',
        title: 'Test clip',
      })
    ).rejects.toMatchObject({ code: 'SCHEMA_MISSING' } satisfies Partial<PrepApiError>);
  });
});

describe('create_fgg_prep.sql Security Hardening Assertions', () => {
  const sqlPath = path.resolve(process.cwd(), 'src/scripts/create_fgg_prep.sql');
  const sql = fs.readFileSync(sqlPath, 'utf-8');

  it('does not seed a default 1999 PIN and uses pgcrypto bcrypt with lockout state', () => {
    expect(sql).not.toContain("'1999'");
    expect(sql).toContain("extensions.gen_salt('bf'");
    expect(sql).toContain('extensions.crypt(');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.prep_pin_state');
  });

  it('revokes open anon table access, drops legacy PIN helper, and locks internal session helper', () => {
    expect(sql).not.toContain('FOR SELECT\n  TO anon');
    expect(sql).not.toContain('FOR INSERT\n  TO anon');
    expect(sql).toContain('DROP POLICY IF EXISTS "Prep episodes are readable by everyone"');
    expect(sql).toContain('DROP POLICY IF EXISTS "Prep clips are readable by everyone"');
    expect(sql).toContain('DROP POLICY IF EXISTS "Anyone can submit prep clips"');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.prep_sessions');
    expect(sql).toContain('DROP FUNCTION IF EXISTS public.prep_check_pin_readonly(text);');
    expect(sql).not.toContain('CREATE OR REPLACE FUNCTION public.prep_check_pin_readonly');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.prep_check_session(text) FROM PUBLIC;');
    expect(sql).not.toContain('GRANT EXECUTE ON FUNCTION public.prep_check_session');
  });

  it('enforces CHECK constraints on prep_clips and status/limit guards in prep_create_clip', () => {
    expect(sql).toContain('CHECK (length(trim(submitter_name)) BETWEEN 1 AND 60)');
    expect(sql).toContain('CHECK (timestamp_sec BETWEEN 0 AND 14400)');
    expect(sql).toContain('CHECK (length(trim(title)) BETWEEN 1 AND 140)');
    expect(sql).toContain('CHECK (length(context_note) <= 500)');
    expect(sql).toContain("'Dud/Stud/Pud'");
    expect(sql).toContain("'Chubtext'");
    expect(sql).toContain("IF v_status <> 'open' THEN");
    expect(sql).toContain('IF v_clip_count >= 60 THEN');
  });
});
