"""
prompt_builder.py — Attachment-first External LLM Prompt Builder and Paste-Back Validator/Ingester.
Generates concise, copy-ready prompts that reference attached <episode_id>chunk_1..3.txt files
(without dumping raw transcript text inline, avoiding browser LLM character limits).
"""
from datetime import datetime, timezone
import json
from pathlib import Path
from typing import Dict, Any, Optional

from llm_client import _extract_json
from pipeline.state import (
    get_episodes_dir,
    load_step_state,
    save_step_state,
    update_step_state,
    parse_season_episode_from_id,
)
from pipeline.step6_credits import number_to_words, export_clean_scroll_for_resolve
from pipeline.validators import (
    validate_credit_scroll,
    validate_reviews_data,
    validate_youtube_description,
)

ADMIN_TOOLS_DIR = Path(__file__).resolve().parent.parent
CREDITS_SKILL_PATH = ADMIN_TOOLS_DIR / "skills" / "credit_scroll_skill.md"
YOUTUBE_SKILL_PATH = ADMIN_TOOLS_DIR / "skills" / "youtube_description_skill.md"
REVIEWS_SKILL_PATH = ADMIN_TOOLS_DIR / "transcript_review_skill.md"


def build_external_llm_prompt(
    step_name: str,
    episode_id: str,
    podcast_episode_number: int = 8,
    guest_name: Optional[str] = None,
    cta_url: str = "https://familyguyguys.com",
) -> str:
    """
    Builds a copy-ready prompt for an external web subscription LLM (e.g. Claude / ChatGPT).
    Does NOT inline the raw transcript chunks; instructs the model to read the 3 attached
    <episode_id>chunk_1.txt, <episode_id>chunk_2.txt, and <episode_id>chunk_3.txt files.
    """
    clean_id = episode_id.lower().strip()
    ep_dir = get_episodes_dir(clean_id)
    state_data = load_step_state(clean_id)
    parsed_s, parsed_e = parse_season_episode_from_id(clean_id)

    metadata: Dict[str, Any] = {}
    meta_path = ep_dir / "metadata.json"
    if meta_path.exists():
        try:
            with open(meta_path, "r", encoding="utf-8") as f:
                metadata = json.load(f)
        except Exception:
            metadata = {}

    title = metadata.get("title") or state_data.get("episode_title") or clean_id
    season = metadata.get("season") or state_data.get("season") or parsed_s
    ep_num = metadata.get("episode_number") or metadata.get("episode") or state_data.get("episode") or parsed_e
    summary = metadata.get("summary") or ""
    writers = ", ".join(metadata.get("writers") or []) if isinstance(metadata.get("writers"), list) else (metadata.get("writer") or "")
    director = metadata.get("director") or ""
    g_clean = (guest_name or state_data.get("guest_name") or "").strip() or None

    c1_name = f"{clean_id}chunk_1.txt"
    c2_name = f"{clean_id}chunk_2.txt"
    c3_name = f"{clean_id}chunk_3.txt"

    attachment_header = f"""## Attached Transcript Files (Read All 3 Before Generating)
- `{c1_name}` (Part 1: Cold Open & Early Discussion)
- `{c2_name}` (Part 2: Mid-Episode Breakdown & Bits)
- `{c3_name}` (Part 3: Climax, Final Host Ratings & Outro)

Please read all three attached transcript chunk files (`{c1_name}`, `{c2_name}`, `{c3_name}`) in full before writing your response."""

    if step_name == "step6_credits":
        skill_text = CREDITS_SKILL_PATH.read_text(encoding="utf-8") if CREDITS_SKILL_PATH.exists() else ""
        episodes_remaining = 461 - podcast_episode_number
        spelled_countdown = number_to_words(episodes_remaining)
        guest_line = f"Special Guest: {g_clean} joining Jason Hackett, Tyler Simpson, and Collin Brown" if g_clean else "Regular 3-host episode: Jason Hackett, Tyler Simpson, and Collin Brown (NO guest)"

        return f"""{skill_text}

{attachment_header}

## Episode Context
- Episode ID: `{clean_id}`
- Podcast Episode Number: #{podcast_episode_number}
- Family Guy Episode: Season {season}, Episode {ep_num} — "{title}"
- Official Plot Synopsis: {summary}
- Written by: {writers} | Directed by: {director}
- Host / Guest Lineup: {guest_line}
- Episodes Remaining Countdown: `{episodes_remaining} Episodes Remaining` (or `{spelled_countdown} Episodes Remaining`)

## Output Instructions
1. Pull specific jokes, recurring segments, confessions, and rating units directly from the 3 attached transcript files (`{c1_name}`, `{c2_name}`, `{c3_name}`).
2. Follow the 4-tier escalation structure (Tier 1 real credits -> Tier 2 mundane fake -> Tier 3 episode-specific bit credits -> Tier 4 full absurdity + disclaimers + `{episodes_remaining} Episodes Remaining` countdown).
3. Standard numeric digits (e.g. `{episodes_remaining} Episodes Remaining`, `$0.00`, `Episode #{podcast_episode_number}`) are supported by our scroll font and may be used naturally.
4. Return the complete credit scroll in clean Markdown."""

    if step_name == "step2_reviews":
        skill_text = REVIEWS_SKILL_PATH.read_text(encoding="utf-8") if REVIEWS_SKILL_PATH.exists() else ""
        speakers_list = f"Jason, Collin, Tyler, and guest {g_clean}" if g_clean else "Jason, Collin, and Tyler (do NOT include any fourth speaker)"
        return f"""{skill_text}

{attachment_header}

## Episode Context
- episode_id: `{clean_id}`
- episode_title: "{title}" (Season {season}, Episode {ep_num})
- Required speakers in `reviews`: {speakers_list}

## Output Instructions
1. Read all 3 attached transcript chunks (`{c1_name}`, `{c2_name}`, `{c3_name}`) and locate each speaker's FINAL committed rating (typically in `{c3_name}`).
2. Write every `review` strictly in the FIRST PERSON (`"I"`, `"my"`, `"me"`) in that speaker's voice, summarizing their actual jokes and thoughts from the transcript.
3. Write all numeric scores and scales using standard numeric digits (e.g. `4.5`, `4.25 out of 5`, `95/100 bikinied Lois`) in both `review` and `rating_source_note`, converting any spelled-out ASR numbers into digits.
4. Return ONLY the valid JSON object matching the Part 1 Review Output Schema."""

    if step_name == "step3_transcript":
        hosts_str = f"Jason, Tyler, Collin, and guest {g_clean}" if g_clean else "Jason, Tyler, and Collin"
        return f"""You are the editorial producer for the "Family Guy Guys" podcast ({hosts_str}).

{attachment_header}

## Episode Context
- Episode ID: `{clean_id}`
- Family Guy Season {season} Episode {ep_num}: "{title}"
- Official Plot Summary: {summary}

## Output Instructions
Read the 3 attached transcript chunk files (`{c1_name}`, `{c2_name}`, `{c3_name}`) and generate a JSON object with:
1. `"intro"`: 115 to 180 words of natural editorial context describing what the guys actually talk about in the cold open, the plot beats of "{title}", recurring bits mentioned in this episode, and their final ratings/units. No generic AI filler ("deep dive", "hilarious", "iconic", "must-watch", "unforgettable") and no em/en dashes.
2. `"seo_description"`: A natural meta description strictly between 140 and 158 characters (including spaces) mentioning "{title}" and 1-2 real discussion details.
3. `"section_headings"`: Exactly 3 descriptive, episode-specific headings corresponding to `{c1_name}`, `{c2_name}`, and `{c3_name}`:
   - `"Part 1: [Specific Cold Open & Early Episode Topics]"`
   - `"Part 2: [Specific Mid-Episode Discussion & Bits]"`
   - `"Part 3: [Specific Climax, Final Ratings & Closing]"`

Return ONLY a valid JSON object:
```json
{{
  "intro": "...",
  "seo_description": "...",
  "section_headings": [
    "Part 1: ...",
    "Part 2: ...",
    "Part 3: ..."
  ]
}}
```"""

    if step_name == "step5_youtube":
        skill_text = YOUTUBE_SKILL_PATH.read_text(encoding="utf-8") if YOUTUBE_SKILL_PATH.exists() else ""
        chapters_path = ep_dir / "chapters.txt"
        chapters_text = chapters_path.read_text(encoding="utf-8").strip() if chapters_path.exists() else "00:00 Cold Open"
        primary_phrase = f'Family Guy Season {season} Episode {ep_num} "{title}"'
        guest_var = f"- guest_name: {g_clean}" if g_clean else "- guest_name: None (Regular 3-host episode: Jason, Collin, Tyler)"
        return f"""{skill_text}

{attachment_header}

## Input Variables
- episode_title: {title}
- season_episode: Season {season}, Episode {ep_num}
- primary_keyphrase: {primary_phrase}
- episode_plot_summary: {summary}
{guest_var}
- call_to_action_url: {cta_url}
- chapters_list:
{chapters_text}

## Output Instructions
Read the 3 attached transcript chunks (`{c1_name}`, `{c2_name}`, `{c3_name}`) and generate the publish-ready YouTube description with the exact TIMESTAMPS block above, zero em/en/double-hyphen dashes, straight quotes only, and 2 to 5 hashtags."""

    raise ValueError(f"Unsupported step_name for external prompt builder: {step_name}")


def ingest_external_llm_output(
    step_name: str,
    episode_id: str,
    raw_text: str,
    podcast_episode_number: int = 8,
    guest_name: Optional[str] = None,
    provider: Optional[str] = None,
    model: Optional[str] = None,
    run_humanizer: bool = True,
    thinking_level: Optional[str] = None,
    steering_notes: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Validates, normalizes, and saves pasted output from an external LLM into the episode's artifacts and state.
    For step5_youtube, also runs the pasted YouTube description through the /humanizer skill when enabled.
    """
    clean_id = episode_id.lower().strip()
    ep_dir = get_episodes_dir(clean_id)
    cleaned = (raw_text or "").strip()
    if not cleaned:
        raise ValueError("Pasted LLM output cannot be empty.")

    provenance = {
        "provider": "external",
        "model": "manual-paste",
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }

    if step_name == "step6_credits":
        if cleaned.startswith("```markdown"):
            cleaned = cleaned[len("```markdown"):].strip()
        elif cleaned.startswith("```"):
            cleaned = cleaned[len("```"):].strip()
        if cleaned.endswith("```"):
            cleaned = cleaned[:-3].strip()

        val_res = validate_credit_scroll(cleaned, podcast_episode_number=podcast_episode_number)
        out_path = ep_dir / "credits.md"
        out_path.write_text(cleaned, encoding="utf-8")
        resolve_export = export_clean_scroll_for_resolve(cleaned, clean_id)
        artifacts = {
            "credits": str(out_path),
            "credits_resolve": resolve_export["episode_artifact_path"],
        }
        update_step_state(
            clean_id,
            "step6_credits",
            "done" if val_res["passed"] else "error",
            logs=f"Step 6 Saved via External LLM Paste.\nValidation: {'PASSED' if val_res['passed'] else 'FAILED'}",
            artifacts=artifacts,
            validation=val_res,
            approved=val_res["passed"],
            llm_provenance=provenance,
        )
        return {
            "status": "done" if val_res["passed"] else "error",
            "validation": val_res,
            "artifacts": artifacts,
            "artifact_path": str(out_path),
        }

    if step_name == "step2_reviews":
        reviews_data = _extract_json(cleaned)
        reviews_data["episode_id"] = clean_id
        val_res = validate_reviews_data(reviews_data, guest_name=guest_name)
        out_path = ep_dir / "reviews.json"
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(reviews_data, f, indent=2)
        artifacts = {"reviews": str(out_path)}
        update_step_state(
            clean_id,
            "step2_reviews",
            "done" if val_res["passed"] else "error",
            logs=f"Step 2 Saved via External LLM Paste.\nValidation: {'PASSED' if val_res['passed'] else 'FAILED'}",
            artifacts=artifacts,
            validation=val_res,
            approved=val_res["passed"],
            llm_provenance=provenance,
        )
        return {
            "status": "done" if val_res["passed"] else "error",
            "validation": val_res,
            "artifacts": artifacts,
            "artifact_path": str(out_path),
        }

    if step_name == "step3_transcript":
        parsed = _extract_json(cleaned)
        intro_val = str(parsed.get("intro", "")).strip()
        seo_val = str(parsed.get("seo_description", "")).strip()
        raw_headings = parsed.get("section_headings") or []
        headings_val = [str(h).strip() for h in raw_headings if str(h).strip()]
        state_data = load_step_state(clean_id)
        if intro_val:
            state_data["transcript_intro"] = intro_val
        if seo_val:
            state_data["transcript_seo_description"] = seo_val
        if len(headings_val) == 3:
            state_data["section_headings"] = headings_val
        save_step_state(clean_id, state_data)
        return {"status": "done", "intro": intro_val, "seo_description": seo_val, "section_headings": headings_val}

    if step_name == "step5_youtube":
        from pipeline.step5_youtube import (
            _normalize_youtube_description,
            _strip_markdown_fences,
            _write_humanizer_audit,
            humanize_youtube_description,
        )

        for stale_name in ("llm_raw_step5_humanizer.txt", "youtube_humanizer_audit.json"):
            stale_file = ep_dir / stale_name
            if stale_file.exists():
                try:
                    stale_file.unlink()
                except Exception:
                    pass

        pasted_draft = _strip_markdown_fences(cleaned)
        draft_path = ep_dir / "youtube_description_draft.txt"
        draft_path.write_text(pasted_draft, encoding="utf-8")

        normalized_draft = _normalize_youtube_description(pasted_draft)
        final_text = normalized_draft
        humanized = False
        humanizer_error: Optional[str] = None
        first_rewrite = ""
        survived_tells = ""
        saved_audit_path: Optional[Path] = None
        humanizer_prov: Dict[str, Any]

        if run_humanizer:
            try:
                h_res = humanize_youtube_description(
                    normalized_draft,
                    provider=provider,
                    model=model,
                    thinking_level=thinking_level,
                    steering_notes=steering_notes,
                )
                final_text = h_res["description"]
                first_rewrite = h_res.get("first_rewrite", "")
                survived_tells = h_res.get("survived_tells", "")
                saved_audit_path = _write_humanizer_audit(ep_dir, h_res)
                humanized = True
                humanizer_prov = {
                    "applied": True,
                    "provider": h_res["provider"],
                    "model": h_res["model"],
                    "thinking_level": h_res.get("thinking_level"),
                    "skill_path": h_res["skill_path"],
                    "humanized_at": h_res["humanized_at"],
                }
            except Exception as he:
                (ep_dir / "llm_raw_step5_humanizer.txt").write_text(str(he), encoding="utf-8")
                humanizer_error = str(he)
                humanizer_prov = {
                    "applied": False,
                    "provider": provider,
                    "model": model,
                    "thinking_level": thinking_level,
                    "error": str(he),
                }
        else:
            humanizer_prov = {"applied": False, "skipped": True}

        val_res = validate_youtube_description(final_text)
        out_path = ep_dir / "youtube_description.txt"
        out_path.write_text(final_text, encoding="utf-8")

        provenance["humanizer"] = humanizer_prov
        artifacts = {
            "youtube_description": str(out_path),
            "youtube_description_draft": str(draft_path),
        }
        if saved_audit_path is not None:
            artifacts["youtube_humanizer_audit"] = str(saved_audit_path)
        step_ok = val_res["passed"] and not humanizer_error

        if humanized:
            h_log = (
                f"PASSED ({humanizer_prov['provider']} / {humanizer_prov['model']}, "
                f"thinking={humanizer_prov.get('thinking_level')})"
            )
        elif humanizer_error:
            h_log = f"FAILED ({humanizer_error}) — preserved pasted draft"
        else:
            h_log = "SKIPPED"

        log_msg = (
            f"Step 5 Saved via External LLM Paste.\n"
            f"/humanizer pass: {h_log}\n"
            f"Validation: {'PASSED' if val_res['passed'] else 'FAILED'}"
        )

        update_step_state(
            clean_id,
            "step5_youtube",
            "done" if step_ok else "error",
            logs=log_msg,
            artifacts=artifacts,
            validation=val_res,
            approved=step_ok,
            llm_provenance=provenance,
        )
        return {
            "status": "done" if step_ok else "error",
            "validation": val_res,
            "artifacts": artifacts,
            "artifact_path": str(out_path),
            "description": final_text,
            "draft": normalized_draft,
            "first_rewrite": first_rewrite,
            "survived_tells": survived_tells,
            "humanized": humanized,
            "humanizer_error": humanizer_error,
            "humanizer_provenance": humanizer_prov,
        }

    raise ValueError(f"Unsupported step_name for external output ingest: {step_name}")
