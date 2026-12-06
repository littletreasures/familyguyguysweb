"""
step3_transcript.py — Reassembles 3 transcript chunks into a single structured,
validated document, validates against transcript_schema.py, and performs gated
upsert into Supabase `episode_transcripts`.
"""
from datetime import datetime, timezone
import json
import os
import re
from pathlib import Path
from typing import Dict, Any, List, Optional

import config
from llm_client import generate_text, _extract_json
from pipeline.state import (
    get_episodes_dir,
    update_step_state,
    load_step_state,
    save_step_state,
    assert_safe_publish,
)
from pipeline.step0_transcript_prep import get_episode_chunk_paths
from transcript_cleaner import calculate_plain_text
from transcript_ingest import parse_riverside_text
from transcript_schema import validate_transcript_dict
from transcript_upsert import build_transcript_row, upsert_transcript

DEFAULT_SECTION_HEADINGS = [
    "Part 1: Cold Open & Act I",
    "Part 2: Act II & Discussion",
    "Part 3: Final Ratings & Closing",
]


def _sample_chunk_dialogue(chunk_text: str, max_chars: int = 3500) -> str:
    """Samples beginning, middle, and end of a transcript chunk for LLM context."""
    clean = chunk_text.strip()
    if len(clean) <= max_chars:
        return clean
    third = max_chars // 3
    mid_start = max(0, (len(clean) // 2) - (third // 2))
    return (
        clean[:third]
        + "\n...\n"
        + clean[mid_start:mid_start + third]
        + "\n...\n"
        + clean[-third:]
    )


def generate_transcript_editorial_metadata(
    episode_id: str,
    chunk_paths: Optional[List[str]] = None,
    provider: Optional[str] = None,
    model: Optional[str] = None,
    max_tokens: int = 8192,
    thinking_level: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Uses the configured LLM to generate episode-specific editorial metadata for Step 3:
    - intro: 110–185 words describing the cold open, episode recap, recurring bits, and final ratings.
    - seo_description: 140–160 characters meta description.
    - section_headings: 3 specific headings for Part 1, Part 2, and Part 3 based on the 3 chunks.
    Persists the generated values into admin-tools/state/<episode_id>.json.
    """
    prov_used = (provider or config.LLM_PROVIDER).lower().strip()
    model_used = model or config.DEFAULT_PROVIDER_MODELS.get(prov_used, "gemini-4-argon")

    ep_dir = get_episodes_dir(episode_id)
    state_data = load_step_state(episode_id)

    if not chunk_paths:
        chunks_dir = ep_dir / "chunks"
        chunk_paths = [str(p) for p in get_episode_chunk_paths(episode_id, chunks_dir=chunks_dir)]

    chunk_samples = []
    for idx, p in enumerate(chunk_paths):
        if os.path.exists(p):
            with open(p, "r", encoding="utf-8", errors="replace") as f:
                chunk_samples.append(_sample_chunk_dialogue(f.read(), max_chars=3500))
        else:
            chunk_samples.append("")

    metadata = {}
    meta_path = ep_dir / "metadata.json"
    if meta_path.exists():
        try:
            with open(meta_path, "r", encoding="utf-8") as f:
                metadata = json.load(f)
        except Exception:
            pass

    reviews = []
    rev_path = ep_dir / "reviews.json"
    if rev_path.exists():
        try:
            with open(rev_path, "r", encoding="utf-8") as f:
                reviews = json.load(f).get("reviews", [])
        except Exception:
            pass

    title = metadata.get("title") or state_data.get("episode_title") or episode_id
    season = metadata.get("season") or state_data.get("season") or 2
    ep_num = metadata.get("episode_number") or metadata.get("episode") or state_data.get("episode") or 1
    summary = metadata.get("summary", "")
    guest_name = (state_data.get("guest_name") or "").strip()
    hosts_str = f"Jason, Tyler, Collin, and guest {guest_name}" if guest_name else "Jason, Tyler, and Collin"

    prompt = f"""You are the editorial producer for the "Family Guy Guys" podcast ({hosts_str}).
Generate the transcript page editorial metadata and 3 episode-specific section headings for:
Family Guy Season {season} Episode {ep_num}: "{title}"
Official Plot Summary: {summary}

Host Reviews & Final Ratings Summary:
{json.dumps(reviews, indent=2) if reviews else "See Chunk 3 excerpt below."}

## Chunk 1 Excerpt (Part 1 of Transcript):
{chunk_samples[0]}

## Chunk 2 Excerpt (Part 2 of Transcript):
{chunk_samples[1]}

## Chunk 3 Excerpt (Part 3 of Transcript):
{chunk_samples[2]}

Requirements:
1. "intro": Write 115 to 180 words of specific, natural editorial context for the episode transcript page.
   - Describe what the guys actually talk about in the cold open, the specific plot beats of "{title}", recurring bits mentioned in this episode (e.g. Stewie Gay Watch, Gaggers Gold, Structure Head, Patreon threat, or new bits coined in the episode), and their final ratings/units.
   - No generic AI filler ("deep dive", "hilarious", "iconic", "must-watch", "unforgettable"). No em dashes (—) or en dashes (–).
2. "seo_description": Write a natural meta description strictly between 140 and 158 characters (including spaces).
   - Mention "{title}" and 1-2 specific discussion details from this episode.
   - MUST be <= 160 characters and >= 140 characters.
3. "section_headings": Provide an array of exactly 3 descriptive, episode-specific headings corresponding to Chunk 1, Chunk 2, and Chunk 3:
   - Format as:
     - "Part 1: [Specific Cold Open & Early Episode Topics from Chunk 1]"
     - "Part 2: [Specific Mid-Episode Discussion & Bits from Chunk 2]"
     - "Part 3: [Specific Climax, Final Ratings & Closing from Chunk 3]"
   - Do NOT use generic labels like "Part 1: Cold Open & Act I" or "Part 2: Act II & Discussion". Name the actual bits and plot points discussed in each chunk!

Return ONLY a valid JSON object matching this exact schema:
{{
  "intro": "...",
  "seo_description": "...",
  "section_headings": [
    "Part 1: ...",
    "Part 2: ...",
    "Part 3: ..."
  ]
}}"""

    thinking_used = (
        thinking_level if thinking_level is not None else getattr(config, "LLM_THINKING_LEVEL", "high")
    )
    raw_output = generate_text(
        prompt,
        max_tokens=max_tokens,
        provider=prov_used,
        model=model_used,
        temperature=0.7,
        thinking_level=thinking_used,
    )
    parsed = _extract_json(raw_output)

    intro_val = str(parsed.get("intro", "")).strip()
    seo_val = str(parsed.get("seo_description", "")).strip()
    if len(seo_val) > 160:
        seo_val = seo_val[:157].rstrip(" ,;:-") + "..."

    raw_headings = parsed.get("section_headings", [])
    headings_val = []
    if isinstance(raw_headings, list) and len(raw_headings) == 3:
        for i, h in enumerate(raw_headings):
            h_clean = str(h).strip()
            if not h_clean.lower().startswith(f"part {i + 1}"):
                h_clean = f"Part {i + 1}: {h_clean}"
            headings_val.append(h_clean)
    else:
        headings_val = list(DEFAULT_SECTION_HEADINGS)

    # Save generated values to persistent state
    if intro_val:
        state_data["transcript_intro"] = intro_val
    if seo_val:
        state_data["transcript_seo_description"] = seo_val
    if headings_val:
        state_data["section_headings"] = headings_val
    save_step_state(episode_id, state_data)

    return {
        "intro": intro_val,
        "seo_description": seo_val,
        "section_headings": headings_val,
        "provider": prov_used,
        "model": model_used,
    }


def reassemble_transcript_sections(
    chunk_paths: List[str],
    section_headings: Optional[List[str]] = None
) -> List[Dict[str, Any]]:
    """
    Parses each chunk file and reassembles into 3 structured sections.
    Reconciles boundary timestamps across adjacent chunks so:
    - section[i].end_seconds == section[i+1].start_seconds (zero-gap, zero-overlap)
    - entry bounds strictly respect section bounds
    """
    if len(chunk_paths) != 3:
        raise ValueError(f"Expected exactly 3 chunk file paths, got {len(chunk_paths)}")

    default_headings = [
        "Part 1: Cold Open & Act I",
        "Part 2: Act II & Discussion",
        "Part 3: Final Ratings & Closing"
    ]

    parsed_sections: List[Dict[str, Any]] = []

    for idx, path in enumerate(chunk_paths):
        if not os.path.exists(path):
            raise FileNotFoundError(f"Transcript chunk not found at: {path}")

        with open(path, "r", encoding="utf-8", errors="replace") as f:
            content = f.read()

        heading = section_headings[idx] if (section_headings and idx < len(section_headings)) else default_headings[idx]
        section_id = f"part-{idx + 1}"

        sec_list = parse_riverside_text(content, default_heading=heading)
        if not sec_list or not sec_list[0].get("entries"):
            raise ValueError(f"No valid transcript entries parsed from {path}")

        section = sec_list[0]
        section["id"] = section_id
        section["heading"] = heading
        parsed_sections.append(section)

    # Reconcile boundary transitions between chunk 1 -> chunk 2
    c2_start = parsed_sections[1]["entries"][0]["start_seconds"]
    parsed_sections[0]["entries"][-1]["end_seconds"] = c2_start
    parsed_sections[0]["end_seconds"] = c2_start
    parsed_sections[1]["start_seconds"] = c2_start

    # Reconcile boundary transitions between chunk 2 -> chunk 3
    c3_start = parsed_sections[2]["entries"][0]["start_seconds"]
    parsed_sections[1]["entries"][-1]["end_seconds"] = c3_start
    parsed_sections[1]["end_seconds"] = c3_start
    parsed_sections[2]["start_seconds"] = c3_start

    # Ensure last entry of chunk 3 matches chunk 3 end_seconds
    c3_last_end = parsed_sections[2]["entries"][-1]["end_seconds"]
    parsed_sections[2]["end_seconds"] = c3_last_end

    return parsed_sections


def validate_transcript_editorial_metadata(
    intro: str,
    seo_description: str,
) -> Dict[str, Any]:
    errors = []
    warnings = []
    intro_clean = (intro or "").strip()
    seo_clean = (seo_description or "").strip()
    intro_words = len(intro_clean.split())
    seo_length = len(seo_clean)
    if not intro_clean:
        errors.append("Transcript intro is required for a live publish.")
    elif intro_words < 100 or intro_words > 200:
        warnings.append(
            f"Transcript intro is {intro_words} words; recommended range is 100–200."
        )
    if not seo_clean:
        errors.append("SEO description is required for a live publish.")
    elif seo_length < 140 or seo_length > 160:
        warnings.append(
            f"SEO description is {seo_length} characters; recommended range is 140–160."
        )
    return {
        "passed": not errors,
        "errors": errors,
        "warnings": warnings,
    }


def run_step3_transcript(
    episode_id: str,
    publish: bool = False,
    dry_run: bool = True,
    chunks_dir: Optional[str] = None,
    section_headings: Optional[List[str]] = None,
    intro: str = "",
    seo_description: str = "",
    auto_generate_editorial: bool = False,
    provider: Optional[str] = None,
    model: Optional[str] = None,
    thinking_level: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Executes Step 3:
    1. Reassembles 3 transcript chunks into 1 document with 3 non-overlapping sections.
    2. Reconciles inter-chunk boundary timestamps.
    3. Optionally auto-generates episode-specific intro, seo_description, and section_headings via LLM.
    4. Runs schema validation (transcript_schema.py).
    5. Calculates plain_text and word_count.
    6. Saves artifact to episodes/<episode_id>/transcript.json.
    7. Executes gated Supabase upsert (respecting assert_safe_publish and dry_run).
    8. Updates state.
    """
    update_step_state(episode_id, "step3_transcript_publish", "running", logs="Starting Step 3: Transcript Reassembly & Upsert...")

    # Hard guard against unauthorized live writes on test episodes
    assert_safe_publish(episode_id, dry_run=dry_run)

    ep_dir = get_episodes_dir(episode_id)
    target_chunks_dir = Path(chunks_dir) if chunks_dir else ep_dir / "chunks"

    chunk_paths = [str(p) for p in get_episode_chunk_paths(episode_id, chunks_dir=target_chunks_dir)]

    for p in chunk_paths:
        if not os.path.exists(p):
            err = f"Missing required chunk file: {p}. Ensure Step 0 has completed."
            update_step_state(episode_id, "step3_transcript_publish", "error", logs=err)
            raise FileNotFoundError(err)

    llm_provenance = None
    needs_intro = not (intro or "").strip()
    needs_seo = not (seo_description or "").strip()
    needs_headings = (
        not section_headings
        or len(section_headings) != 3
        or [h.strip() for h in section_headings] == DEFAULT_SECTION_HEADINGS
    )

    if auto_generate_editorial and (needs_intro or needs_seo or needs_headings):
        try:
            generated = generate_transcript_editorial_metadata(
                episode_id,
                chunk_paths=chunk_paths,
                provider=provider,
                model=model,
                thinking_level=thinking_level,
            )
            if needs_intro and generated.get("intro"):
                intro = generated["intro"]
            if needs_seo and generated.get("seo_description"):
                seo_description = generated["seo_description"]
            if needs_headings and generated.get("section_headings"):
                section_headings = generated["section_headings"]
            llm_provenance = generated.get("llm_provenance")
        except Exception as e:
            # Log warning in state if dry_run, or allow editorial_validation to catch missing fields on live publish
            print(f"[Step 3] Warning: Auto-generation of transcript editorial metadata failed: {e}")

    # 1. Reassemble sections
    sections = reassemble_transcript_sections(chunk_paths, section_headings=section_headings)

    # 2. Build draft document
    raw_doc = {
        "episode_id": episode_id.lower().strip(),
        "status": "published" if publish else "draft",
        "source": "riverside",
        "language": "en",
        "transcript_version": 1,
        "intro": intro.strip() if intro else None,
        "seo_description": seo_description.strip() if seo_description else None,
        "sections": sections,
    }

    # 3. Validate & build database row (recomputes plain_text and word_count)
    row = build_transcript_row(raw_doc, publish=publish)
    validated = validate_transcript_dict(row)

    # 4. Save local artifact to episodes/<episode_id>/transcript.json
    out_path = ep_dir / "transcript.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(row, f, indent=2)

    # Persist updated editorial fields in episode state so UI stays synchronized
    state = load_step_state(episode_id)
    if intro and intro.strip():
        state["transcript_intro"] = intro.strip()
    if seo_description and seo_description.strip():
        state["transcript_seo_description"] = seo_description.strip()
    save_step_state(episode_id, state)

    artifacts = {
        "transcript": str(out_path)
    }

    # 5. Validate editorial metadata and execute gated database upsert
    editorial_validation = validate_transcript_editorial_metadata(
        intro,
        seo_description,
    )
    if publish and not dry_run and not editorial_validation["passed"]:
        err_msg = "Cannot publish transcript: " + "; ".join(editorial_validation["errors"])
        update_step_state(
            episode_id,
            "step3_transcript_publish",
            "error",
            logs=err_msg,
            artifacts=artifacts,
            validation=editorial_validation,
            approved=False,
            llm_provenance=llm_provenance,
        )
        raise ValueError(err_msg)

    upsert_transcript(row, allow_live_write=not dry_run, dry_run=dry_run)

    # 6. Build section summary for audit and logs
    section_summary = [
        {
            "id": s["id"],
            "heading": s["heading"],
            "start_seconds": s["start_seconds"],
            "end_seconds": s["end_seconds"],
            "entries_count": len(s["entries"]),
            "duration_minutes": round((s["end_seconds"] - s["start_seconds"]) / 60.0, 1),
        }
        for s in row["sections"]
    ]

    mode_label = "DRY RUN" if dry_run else "LIVE WRITE"
    log_msg = (
        f"Step 3 Complete ({mode_label}):\n"
        f"- Reassembled 3 sections into single document\n"
        f"- Total entries: {sum(s['entries_count'] for s in section_summary)}\n"
        f"- Total word count: {row['word_count']:,} words\n"
        f"- Status: {row['status']}\n"
        f"- Intro words: {len((intro or '').split())} words | SEO chars: {len((seo_description or '').strip())} chars\n"
        f"- Schema validation: PASSED (Pydantic / EpisodeTranscriptModel)\n"
        f"- Section 1 ({section_summary[0]['heading']}): {section_summary[0]['entries_count']} entries, {section_summary[0]['start_seconds']}s -> {section_summary[0]['end_seconds']}s ({section_summary[0]['duration_minutes']} min)\n"
        f"- Section 2 ({section_summary[1]['heading']}): {section_summary[1]['entries_count']} entries, {section_summary[1]['start_seconds']}s -> {section_summary[1]['end_seconds']}s ({section_summary[1]['duration_minutes']} min)\n"
        f"- Section 3 ({section_summary[2]['heading']}): {section_summary[2]['entries_count']} entries, {section_summary[2]['start_seconds']}s -> {section_summary[2]['end_seconds']}s ({section_summary[2]['duration_minutes']} min)\n"
        f"- Artifact saved: {out_path}"
    )

    update_step_state(
        episode_id,
        "step3_transcript_publish",
        "done",
        logs=log_msg,
        artifacts=artifacts,
        validation=editorial_validation,
        approved=True,
        llm_provenance=llm_provenance,
    )

    return {
        "status": "done",
        "artifacts": artifacts,
        "logs": log_msg,
        "sections": section_summary,
        "word_count": row["word_count"],
        "intro": row.get("intro"),
        "seo_description": row.get("seo_description"),
        "section_headings": [s["heading"] for s in row["sections"]],
        "schema_validation": "passed",
        "validation": editorial_validation,
    }
