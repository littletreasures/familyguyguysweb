-- ============================================================================
-- Migration: Add 'Lore' to public.prep_clips glossary_tag CHECK constraint
-- ============================================================================
-- Run this idempotent script in Supabase Dashboard -> SQL Editor.
-- Safe to run multiple times.

DO $$
DECLARE
  v_constraint_name text;
BEGIN
  FOR v_constraint_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.prep_clips'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%glossary_tag%'
  LOOP
    EXECUTE format('ALTER TABLE public.prep_clips DROP CONSTRAINT %I', v_constraint_name);
  END LOOP;

  ALTER TABLE public.prep_clips
    ADD CONSTRAINT prep_clips_glossary_tag_check
    CHECK (glossary_tag IN (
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
    ));
END
$$;
