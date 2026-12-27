-- ============================================================================
-- Migration: FGG Prep Companion App (`prep_episodes`, `prep_clips`, `prep_settings`, `prep_pin_state`)
-- ============================================================================
-- Run this migration in the Supabase Dashboard -> SQL Editor for your
-- familyguyguys.com project. It uses `prep_*` prefixed tables so it never
-- collides with the live `public.episodes` table.
--
-- IMPORTANT — PRODUCTION HOST PASSPHRASE SETUP (REQUIRED BEFORE USE):
-- This script intentionally does NOT seed a default PIN/passphrase.
-- `prep_verify_pin` and all host/admin RPCs fail closed until you insert a
-- strong bcrypt-hashed passphrase into `public.prep_settings`:
--
--   INSERT INTO public.prep_settings (key, value)
--   VALUES (
--     'host_pin_hash',
--     extensions.crypt('REPLACE_WITH_STRONG_PASSPHRASE', extensions.gen_salt('bf', 10))
--   )
--   ON CONFLICT (key) DO UPDATE
--   SET value = EXCLUDED.value,
--       updated_at = now();
--
-- To clear an accidental 15-minute lockout after setting/changing your passphrase:
--   UPDATE public.prep_pin_state SET failed_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = 1;
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ============================================================================
-- 1. PREP SETTINGS & PIN LOCKOUT STATE (Locked to service_role / DEFINER RPCs)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.prep_settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.prep_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on prep_settings" ON public.prep_settings;
CREATE POLICY "Service role full access on prep_settings"
  ON public.prep_settings
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE TABLE IF NOT EXISTS public.prep_pin_state (
  id integer PRIMARY KEY CHECK (id = 1),
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.prep_pin_state (id, failed_attempts, locked_until)
VALUES (1, 0, NULL)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.prep_pin_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on prep_pin_state" ON public.prep_pin_state;
CREATE POLICY "Service role full access on prep_pin_state"
  ON public.prep_pin_state
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- 1B. PREP SESSIONS (Hashed expiring host session tokens; service_role / DEFINER only)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.prep_sessions (
  token_hash text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS prep_sessions_expires_at_idx
  ON public.prep_sessions (expires_at);

ALTER TABLE public.prep_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on prep_sessions" ON public.prep_sessions;
CREATE POLICY "Service role full access on prep_sessions"
  ON public.prep_sessions
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- 2. PREP EPISODES (No direct anon/authenticated access; read via RPCs)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.prep_episodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  title text NOT NULL,
  air_date text,
  writers text,
  recording_at timestamptz,
  imessage_chat_key text NOT NULL DEFAULT 'default',
  guest_name text,
  vtt_raw text NOT NULL DEFAULT '',
  plot_acts_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'locked', 'recorded', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS prep_episodes_code_upper_idx
  ON public.prep_episodes (upper(code));

ALTER TABLE public.prep_episodes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Prep episodes are readable by everyone" ON public.prep_episodes;
DROP POLICY IF EXISTS "Service role full access on prep_episodes" ON public.prep_episodes;

CREATE POLICY "Service role full access on prep_episodes"
  ON public.prep_episodes
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- 3. PREP CLIPS (Constrained columns; no direct anon/authenticated access)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.prep_clips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  episode_id uuid NOT NULL REFERENCES public.prep_episodes(id) ON DELETE CASCADE,
  submitter_name text NOT NULL
    CHECK (length(trim(submitter_name)) BETWEEN 1 AND 60),
  timestamp_sec integer NOT NULL
    CHECK (timestamp_sec BETWEEN 0 AND 14400),
  timestamp_display text NOT NULL
    CHECK (length(trim(timestamp_display)) BETWEEN 4 AND 12),
  title text NOT NULL
    CHECK (length(trim(title)) BETWEEN 1 AND 140),
  context_note text NOT NULL DEFAULT ''
    CHECK (length(context_note) <= 500),
  glossary_tag text NOT NULL DEFAULT 'General'
    CONSTRAINT prep_clips_glossary_tag_check CHECK (glossary_tag IN (
      'General',
      'Dud/Stud/Pud',
      'Gagger''s Gold',
      'Structurehead Cap',
      'Oof of the Ep',
      'Stewie Gay Watch',
      'Lore',
      'Continuity Error',
      'Mentat Moment',
      'Chubtext'
    )),
  hide_tag_from_others boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  is_backup boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS prep_clips_episode_ts_idx
  ON public.prep_clips (episode_id, timestamp_sec, created_at);

ALTER TABLE public.prep_clips ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Prep clips are readable by everyone" ON public.prep_clips;
DROP POLICY IF EXISTS "Anyone can submit prep clips" ON public.prep_clips;
DROP POLICY IF EXISTS "Service role full access on prep_clips" ON public.prep_clips;

CREATE POLICY "Service role full access on prep_clips"
  ON public.prep_clips
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- 4. SECURITY DEFINER RPC FUNCTIONS
-- ============================================================================

-- Remove legacy PIN-check helper that bypassed lockout state.
DROP FUNCTION IF EXISTS public.prep_check_pin_readonly(text);

-- Internal-only helper (NOT granted to anon/authenticated): validates a hashed
-- expiring host session token and ensures the PIN lockout is not active.
CREATE OR REPLACE FUNCTION public.prep_check_session(p_token text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_locked_until timestamptz;
  v_hash text;
BEGIN
  IF p_token IS NULL OR length(trim(p_token)) = 0 THEN
    RETURN false;
  END IF;

  SELECT locked_until INTO v_locked_until
  FROM public.prep_pin_state
  WHERE id = 1;

  IF v_locked_until IS NOT NULL AND v_locked_until > now() THEN
    RETURN false;
  END IF;

  v_hash := encode(extensions.digest(trim(p_token), 'sha256'), 'hex');

  RETURN EXISTS (
    SELECT 1
    FROM public.prep_sessions
    WHERE token_hash = v_hash
      AND expires_at > now()
  );
END;
$$;

-- Public PIN verifier with 5-attempt / 15-minute brute-force lockout.
-- Issues a 7-day DB-backed session token on success (raw PIN is never persisted client-side).
-- Never raises on wrong PIN so prep_pin_state updates always commit.
CREATE OR REPLACE FUNCTION public.prep_verify_pin(p_pin text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_expected_hash text;
  v_state public.prep_pin_state;
  v_next_attempts integer;
  v_next_lock timestamptz;
  v_token text;
  v_expires_at timestamptz;
BEGIN
  SELECT value INTO v_expected_hash
  FROM public.prep_settings
  WHERE key = 'host_pin_hash'
  LIMIT 1;

  IF v_expected_hash IS NULL OR length(v_expected_hash) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_configured');
  END IF;

  INSERT INTO public.prep_pin_state (id, failed_attempts, locked_until)
  VALUES (1, 0, NULL)
  ON CONFLICT (id) DO NOTHING;

  SELECT * INTO v_state
  FROM public.prep_pin_state
  WHERE id = 1
  FOR UPDATE;

  IF v_state.locked_until IS NOT NULL AND v_state.locked_until > now() THEN
    RETURN jsonb_build_object(
      'ok', false,
      'reason', 'locked',
      'locked_until', v_state.locked_until,
      'attempts_remaining', 0
    );
  END IF;

  IF p_pin IS NOT NULL
     AND length(trim(p_pin)) > 0
     AND extensions.crypt(trim(p_pin), v_expected_hash) = v_expected_hash THEN
    UPDATE public.prep_pin_state
    SET failed_attempts = 0,
        locked_until = NULL,
        updated_at = now()
    WHERE id = 1;

    DELETE FROM public.prep_sessions
    WHERE expires_at <= now();

    v_token := encode(extensions.gen_random_bytes(32), 'hex');
    v_expires_at := now() + interval '7 days';

    INSERT INTO public.prep_sessions (token_hash, expires_at)
    VALUES (encode(extensions.digest(v_token, 'sha256'), 'hex'), v_expires_at);

    RETURN jsonb_build_object(
      'ok', true,
      'session_token', v_token,
      'expires_at', v_expires_at
    );
  END IF;

  v_next_attempts := CASE
    WHEN v_state.locked_until IS NOT NULL AND v_state.locked_until <= now() THEN 1
    ELSE coalesce(v_state.failed_attempts, 0) + 1
  END;

  IF v_next_attempts >= 5 THEN
    v_next_lock := now() + interval '15 minutes';
  ELSE
    v_next_lock := NULL;
  END IF;

  UPDATE public.prep_pin_state
  SET failed_attempts = v_next_attempts,
      locked_until = v_next_lock,
      updated_at = now()
  WHERE id = 1;

  RETURN jsonb_build_object(
    'ok', false,
    'reason', CASE WHEN v_next_lock IS NOT NULL THEN 'locked' ELSE 'invalid' END,
    'locked_until', v_next_lock,
    'attempts_remaining', greatest(0, 5 - v_next_attempts)
  );
END;
$$;

-- Validate an existing host session token
CREATE OR REPLACE FUNCTION public.prep_validate_session(p_token text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  RETURN public.prep_check_session(p_token);
END;
$$;

-- Revoke an existing host session token (logout / lock)
CREATE OR REPLACE FUNCTION public.prep_revoke_session(p_token text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_hash text;
BEGIN
  IF p_token IS NULL OR length(trim(p_token)) = 0 THEN
    RETURN false;
  END IF;

  v_hash := encode(extensions.digest(trim(p_token), 'sha256'), 'hex');
  DELETE FROM public.prep_sessions WHERE token_hash = v_hash;
  RETURN FOUND;
END;
$$;

-- List all prep episodes (session-gated for Host Hub; prevents bulk transcript scraping)
DROP FUNCTION IF EXISTS public.prep_list_episodes(text);
CREATE OR REPLACE FUNCTION public.prep_list_episodes(p_session_token text)
RETURNS SETOF public.prep_episodes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NOT public.prep_check_session(p_session_token) THEN
    RAISE EXCEPTION 'Invalid or expired host session' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT *
  FROM public.prep_episodes
  ORDER BY recording_at DESC NULLS LAST, created_at DESC;
END;
$$;

-- Fetch a single prep episode by exact code (keeps /prep/:code & ?guest=1 working without bulk listing)
CREATE OR REPLACE FUNCTION public.prep_get_episode(p_code text)
RETURNS SETOF public.prep_episodes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean_code text;
BEGIN
  v_clean_code := upper(trim(coalesce(p_code, '')));
  IF length(v_clean_code) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT *
  FROM public.prep_episodes
  WHERE upper(code) = v_clean_code
  LIMIT 1;
END;
$$;

-- List clips for an episode; masks hidden glossary_tag values in SQL unless
-- p_reveal_hidden = true AND a valid host session token is provided.
DROP FUNCTION IF EXISTS public.prep_list_clips(uuid, text, boolean);
CREATE OR REPLACE FUNCTION public.prep_list_clips(
  p_episode_id uuid,
  p_session_token text DEFAULT NULL,
  p_reveal_hidden boolean DEFAULT false
)
RETURNS SETOF public.prep_clips
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_can_reveal boolean;
BEGIN
  v_can_reveal := coalesce(p_reveal_hidden, false) AND public.prep_check_session(p_session_token);

  RETURN QUERY
  SELECT
    c.id,
    c.episode_id,
    c.submitter_name,
    c.timestamp_sec,
    c.timestamp_display,
    c.title,
    c.context_note,
    CASE
      WHEN c.hide_tag_from_others AND NOT v_can_reveal THEN 'HIDDEN'
      ELSE c.glossary_tag
    END AS glossary_tag,
    c.hide_tag_from_others,
    c.is_active,
    c.is_backup,
    c.created_at
  FROM public.prep_clips c
  WHERE c.episode_id = p_episode_id
  ORDER BY c.timestamp_sec ASC, c.created_at ASC;
END;
$$;

-- Submit a clip for an open episode (enforces status = 'open', clip cap <= 60, and tag/length checks)
CREATE OR REPLACE FUNCTION public.prep_create_clip(
  p_episode_id uuid,
  p_submitter_name text,
  p_timestamp_sec integer,
  p_timestamp_display text,
  p_title text,
  p_context_note text DEFAULT '',
  p_glossary_tag text DEFAULT 'General',
  p_hide_tag_from_others boolean DEFAULT false,
  p_is_active boolean DEFAULT true,
  p_is_backup boolean DEFAULT false
)
RETURNS public.prep_clips
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_status text;
  v_clip_count integer;
  v_clean_submitter text;
  v_clean_ts_display text;
  v_clean_title text;
  v_clean_note text;
  v_clean_tag text;
  v_is_backup boolean;
  v_is_active boolean;
  v_row public.prep_clips;
BEGIN
  SELECT status INTO v_status
  FROM public.prep_episodes
  WHERE id = p_episode_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Episode not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_status <> 'open' THEN
    RAISE EXCEPTION 'Submissions are closed for this episode' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_clip_count
  FROM public.prep_clips
  WHERE episode_id = p_episode_id;

  IF v_clip_count >= 60 THEN
    RAISE EXCEPTION 'Clip limit reached for this episode' USING ERRCODE = '54000';
  END IF;

  v_clean_submitter := trim(coalesce(p_submitter_name, ''));
  v_clean_ts_display := trim(coalesce(p_timestamp_display, ''));
  v_clean_title := trim(coalesce(p_title, ''));
  v_clean_note := trim(coalesce(p_context_note, ''));
  v_clean_tag := coalesce(nullif(trim(coalesce(p_glossary_tag, '')), ''), 'General');
  v_is_backup := coalesce(p_is_backup, false);
  v_is_active := CASE WHEN v_is_backup THEN false ELSE coalesce(p_is_active, true) END;

  INSERT INTO public.prep_clips (
    episode_id,
    submitter_name,
    timestamp_sec,
    timestamp_display,
    title,
    context_note,
    glossary_tag,
    hide_tag_from_others,
    is_active,
    is_backup
  )
  VALUES (
    p_episode_id,
    v_clean_submitter,
    coalesce(p_timestamp_sec, 0),
    v_clean_ts_display,
    v_clean_title,
    v_clean_note,
    v_clean_tag,
    coalesce(p_hide_tag_from_others, false),
    v_is_active,
    v_is_backup
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

-- Upsert episode (create or update)
DROP FUNCTION IF EXISTS public.prep_upsert_episode(text, uuid, text, text, text, text, timestamptz, text, text, text, jsonb, text);
CREATE OR REPLACE FUNCTION public.prep_upsert_episode(
  p_session_token text,
  p_id uuid DEFAULT NULL,
  p_code text DEFAULT '',
  p_title text DEFAULT '',
  p_air_date text DEFAULT NULL,
  p_writers text DEFAULT NULL,
  p_recording_at timestamptz DEFAULT NULL,
  p_imessage_chat_key text DEFAULT 'default',
  p_guest_name text DEFAULT NULL,
  p_vtt_raw text DEFAULT '',
  p_plot_acts_json jsonb DEFAULT '[]'::jsonb,
  p_status text DEFAULT 'open'
)
RETURNS public.prep_episodes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_row public.prep_episodes;
  v_clean_code text;
  v_clean_title text;
  v_clean_guest text;
  v_clean_chat text;
  v_clean_status text;
BEGIN
  IF NOT public.prep_check_session(p_session_token) THEN
    RAISE EXCEPTION 'Invalid or expired host session' USING ERRCODE = '42501';
  END IF;

  v_clean_code := upper(trim(coalesce(p_code, '')));
  v_clean_title := trim(coalesce(p_title, ''));
  v_clean_guest := nullif(trim(coalesce(p_guest_name, '')), '');
  v_clean_chat := coalesce(nullif(trim(coalesce(p_imessage_chat_key, '')), ''), 'default');
  v_clean_status := coalesce(nullif(trim(coalesce(p_status, '')), ''), 'open');

  IF length(v_clean_code) = 0 THEN
    RAISE EXCEPTION 'Episode code is required' USING ERRCODE = '22023';
  END IF;
  IF length(v_clean_title) = 0 THEN
    RAISE EXCEPTION 'Episode title is required' USING ERRCODE = '22023';
  END IF;

  IF p_id IS NOT NULL THEN
    UPDATE public.prep_episodes
    SET
      code = v_clean_code,
      title = v_clean_title,
      air_date = nullif(trim(coalesce(p_air_date, '')), ''),
      writers = nullif(trim(coalesce(p_writers, '')), ''),
      recording_at = p_recording_at,
      imessage_chat_key = v_clean_chat,
      guest_name = v_clean_guest,
      vtt_raw = coalesce(p_vtt_raw, ''),
      plot_acts_json = coalesce(p_plot_acts_json, '[]'::jsonb),
      status = v_clean_status,
      updated_at = now()
    WHERE id = p_id
    RETURNING * INTO v_row;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Episode not found' USING ERRCODE = 'P0002';
    END IF;
    RETURN v_row;
  END IF;

  INSERT INTO public.prep_episodes (
    code,
    title,
    air_date,
    writers,
    recording_at,
    imessage_chat_key,
    guest_name,
    vtt_raw,
    plot_acts_json,
    status,
    created_at,
    updated_at
  )
  VALUES (
    v_clean_code,
    v_clean_title,
    nullif(trim(coalesce(p_air_date, '')), ''),
    nullif(trim(coalesce(p_writers, '')), ''),
    p_recording_at,
    v_clean_chat,
    v_clean_guest,
    coalesce(p_vtt_raw, ''),
    coalesce(p_plot_acts_json, '[]'::jsonb),
    v_clean_status,
    now(),
    now()
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

-- Delete episode (cascades to prep_clips)
DROP FUNCTION IF EXISTS public.prep_delete_episode(text, uuid);
CREATE OR REPLACE FUNCTION public.prep_delete_episode(
  p_session_token text,
  p_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NOT public.prep_check_session(p_session_token) THEN
    RAISE EXCEPTION 'Invalid or expired host session' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.prep_episodes WHERE id = p_id;
  RETURN FOUND;
END;
$$;

-- Toggle clip active / backup status
DROP FUNCTION IF EXISTS public.prep_set_clip_status(text, uuid, boolean, boolean);
CREATE OR REPLACE FUNCTION public.prep_set_clip_status(
  p_session_token text,
  p_clip_id uuid,
  p_is_active boolean,
  p_is_backup boolean
)
RETURNS public.prep_clips
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_row public.prep_clips;
BEGIN
  IF NOT public.prep_check_session(p_session_token) THEN
    RAISE EXCEPTION 'Invalid or expired host session' USING ERRCODE = '42501';
  END IF;

  UPDATE public.prep_clips
  SET
    is_active = p_is_active,
    is_backup = p_is_backup
  WHERE id = p_clip_id
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Clip not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_row;
END;
$$;

-- Update full clip details
DROP FUNCTION IF EXISTS public.prep_update_clip(text, uuid, integer, text, text, text, text, boolean, boolean, boolean);
CREATE OR REPLACE FUNCTION public.prep_update_clip(
  p_session_token text,
  p_clip_id uuid,
  p_timestamp_sec integer,
  p_timestamp_display text,
  p_title text,
  p_context_note text,
  p_glossary_tag text,
  p_hide_tag_from_others boolean,
  p_is_active boolean,
  p_is_backup boolean
)
RETURNS public.prep_clips
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_row public.prep_clips;
BEGIN
  IF NOT public.prep_check_session(p_session_token) THEN
    RAISE EXCEPTION 'Invalid or expired host session' USING ERRCODE = '42501';
  END IF;

  UPDATE public.prep_clips
  SET
    timestamp_sec = least(14400, greatest(0, coalesce(p_timestamp_sec, 0))),
    timestamp_display = coalesce(nullif(trim(p_timestamp_display), ''), '00:00'),
    title = trim(coalesce(p_title, '')),
    context_note = trim(coalesce(p_context_note, '')),
    glossary_tag = coalesce(nullif(trim(p_glossary_tag), ''), 'General'),
    hide_tag_from_others = coalesce(p_hide_tag_from_others, false),
    is_active = coalesce(p_is_active, true),
    is_backup = coalesce(p_is_backup, false)
  WHERE id = p_clip_id
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Clip not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_row;
END;
$$;

-- Delete clip
DROP FUNCTION IF EXISTS public.prep_delete_clip(text, uuid);
CREATE OR REPLACE FUNCTION public.prep_delete_clip(
  p_session_token text,
  p_clip_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NOT public.prep_check_session(p_session_token) THEN
    RAISE EXCEPTION 'Invalid or expired host session' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.prep_clips WHERE id = p_clip_id;
  RETURN FOUND;
END;
$$;

-- Revoke public execution on all functions; grant ONLY the 12 public RPCs to anon/authenticated
-- (prep_check_session remains internal-only).
REVOKE ALL ON FUNCTION public.prep_check_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_verify_pin(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_validate_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_revoke_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_list_episodes(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_get_episode(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_list_clips(uuid, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_create_clip(uuid, text, integer, text, text, text, text, boolean, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_upsert_episode(text, uuid, text, text, text, text, timestamptz, text, text, text, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_delete_episode(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_set_clip_status(text, uuid, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_update_clip(text, uuid, integer, text, text, text, text, boolean, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_delete_clip(text, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.prep_verify_pin(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_validate_session(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_revoke_session(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_list_episodes(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_get_episode(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_list_clips(uuid, text, boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_create_clip(uuid, text, integer, text, text, text, text, boolean, boolean, boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_upsert_episode(text, uuid, text, text, text, text, timestamptz, text, text, text, jsonb, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_delete_episode(text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_set_clip_status(text, uuid, boolean, boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_update_clip(text, uuid, integer, text, text, text, text, boolean, boolean, boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_delete_clip(text, uuid) TO anon, authenticated;
