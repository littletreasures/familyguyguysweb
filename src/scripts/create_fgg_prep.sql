-- ============================================================================
-- Migration: FGG Prep Companion App (`prep_episodes`, `prep_clips`, `prep_settings`)
-- ============================================================================
-- Run this migration in the Supabase Dashboard -> SQL Editor for your
-- familyguyguys.com project. It uses `prep_*` prefixed tables so it never
-- collides with the live `public.episodes` table.
--
-- IMPORTANT — PRODUCTION HOST PIN SETUP:
-- By default, this script seeds the shared Host PIN as '1999' (dev fallback).
-- Immediately change the PIN by running:
--
--   UPDATE public.prep_settings
--   SET value = encode(extensions.digest(convert_to('YOUR_SECRET_PIN', 'UTF8'), 'sha256'), 'hex'),
--       updated_at = now()
--   WHERE key = 'host_pin_hash';
--
-- Or replace '1999' in the INSERT below before executing this file.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ============================================================================
-- 1. PREP SETTINGS (Server-side PIN hash storage; locked to service_role/RPC)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.prep_settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.prep_settings (key, value)
VALUES (
  'host_pin_hash',
  encode(extensions.digest(convert_to('1999', 'UTF8'), 'sha256'), 'hex')
)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.prep_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on prep_settings" ON public.prep_settings;
CREATE POLICY "Service role full access on prep_settings"
  ON public.prep_settings
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- 2. PREP EPISODES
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

CREATE POLICY "Prep episodes are readable by everyone"
  ON public.prep_episodes
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "Service role full access on prep_episodes"
  ON public.prep_episodes
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- 3. PREP CLIPS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.prep_clips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  episode_id uuid NOT NULL REFERENCES public.prep_episodes(id) ON DELETE CASCADE,
  submitter_name text NOT NULL CHECK (length(trim(submitter_name)) > 0),
  timestamp_sec integer NOT NULL CHECK (timestamp_sec >= 0),
  timestamp_display text NOT NULL,
  title text NOT NULL CHECK (length(trim(title)) > 0),
  context_note text NOT NULL DEFAULT '',
  glossary_tag text NOT NULL DEFAULT 'General',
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

CREATE POLICY "Prep clips are readable by everyone"
  ON public.prep_clips
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "Anyone can submit prep clips"
  ON public.prep_clips
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

CREATE POLICY "Service role full access on prep_clips"
  ON public.prep_clips
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- 4. SECURITY DEFINER RPC FUNCTIONS (Host PIN-Protected Mutations)
-- ============================================================================

-- Helper: Verify shared host PIN against SHA-256 hash in prep_settings
CREATE OR REPLACE FUNCTION public.prep_verify_pin(p_pin text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_expected_hash text;
  v_candidate_hash text;
BEGIN
  IF p_pin IS NULL OR length(trim(p_pin)) = 0 THEN
    RETURN false;
  END IF;

  SELECT value INTO v_expected_hash
  FROM public.prep_settings
  WHERE key = 'host_pin_hash'
  LIMIT 1;

  IF v_expected_hash IS NULL THEN
    RETURN false;
  END IF;

  v_candidate_hash := encode(extensions.digest(convert_to(trim(p_pin), 'UTF8'), 'sha256'), 'hex');
  RETURN v_candidate_hash = v_expected_hash;
END;
$$;

-- Upsert episode (create or update)
CREATE OR REPLACE FUNCTION public.prep_upsert_episode(
  p_pin text,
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
  IF NOT public.prep_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'Invalid host PIN' USING ERRCODE = '42501';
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
CREATE OR REPLACE FUNCTION public.prep_delete_episode(
  p_pin text,
  p_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NOT public.prep_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'Invalid host PIN' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.prep_episodes WHERE id = p_id;
  RETURN FOUND;
END;
$$;

-- Toggle clip active / backup status
CREATE OR REPLACE FUNCTION public.prep_set_clip_status(
  p_pin text,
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
  IF NOT public.prep_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'Invalid host PIN' USING ERRCODE = '42501';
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
CREATE OR REPLACE FUNCTION public.prep_update_clip(
  p_pin text,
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
  IF NOT public.prep_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'Invalid host PIN' USING ERRCODE = '42501';
  END IF;

  UPDATE public.prep_clips
  SET
    timestamp_sec = greatest(0, coalesce(p_timestamp_sec, 0)),
    timestamp_display = coalesce(nullif(trim(p_timestamp_display), ''), '00:00'),
    title = trim(coalesce(p_title, '')),
    context_note = coalesce(p_context_note, ''),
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
CREATE OR REPLACE FUNCTION public.prep_delete_clip(
  p_pin text,
  p_clip_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NOT public.prep_verify_pin(p_pin) THEN
    RAISE EXCEPTION 'Invalid host PIN' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.prep_clips WHERE id = p_clip_id;
  RETURN FOUND;
END;
$$;

-- Grant execute strictly on the 6 RPCs to anon and authenticated
REVOKE ALL ON FUNCTION public.prep_verify_pin(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_upsert_episode(text, uuid, text, text, text, text, timestamptz, text, text, text, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_delete_episode(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_set_clip_status(text, uuid, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_update_clip(text, uuid, integer, text, text, text, text, boolean, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prep_delete_clip(text, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.prep_verify_pin(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_upsert_episode(text, uuid, text, text, text, text, timestamptz, text, text, text, jsonb, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_delete_episode(text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_set_clip_status(text, uuid, boolean, boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_update_clip(text, uuid, integer, text, text, text, text, boolean, boolean, boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prep_delete_clip(text, uuid) TO anon, authenticated;
