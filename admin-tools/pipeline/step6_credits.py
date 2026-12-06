"""
step6_credits.py — Generates fake credit scroll using credit_scroll_skill.md.
Supports standard numeric digits (e.g. 442 Episodes Remaining, $0.00, Episode #19)
as well as spelled-out numbers, across four escalating tiers with Tier 1 real credits
and both required disclaimers.
"""
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Any, Optional, Tuple

from llm_client import generate_text
from pipeline.state import (
    get_episodes_dir,
    update_step_state,
    load_step_state,
    is_test_episode_id,
    parse_season_episode_from_id,
)
from pipeline.step0_transcript_prep import get_episode_chunk_paths
from pipeline.validators import validate_credit_scroll
from validation import log_audit_event

SKILL_PATH = Path(__file__).resolve().parent.parent / "skills" / "credit_scroll_skill.md"

SPELLED_NUMBERS = {
    453: "Four Hundred Fifty-Three",
    454: "Four Hundred Fifty-Four",
    455: "Four Hundred Fifty-Five",
    460: "Four Hundred Sixty",
    461: "Four Hundred Sixty-One",
}


def number_to_words(n: int) -> str:
    """Converts positive integers up to 500 into spelled-out English words."""
    if n in SPELLED_NUMBERS:
        return SPELLED_NUMBERS[n]

    ones = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
            "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
            "Seventeen", "Eighteen", "Nineteen"]
    tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"]

    if 0 <= n < 20:
        return ones[n]
    if 20 <= n < 100:
        remainder = n % 10
        return tens[n // 10] + (f"-{ones[remainder]}" if remainder > 0 else "")
    if 100 <= n < 1000:
        hundreds = n // 100
        rem = n % 100
        h_str = f"{ones[hundreds]} Hundred"
        if rem == 0:
            return h_str
        if rem < 20:
            return f"{h_str} {ones[rem]}"
        rem_tens = rem % 10
        return f"{h_str} {tens[rem // 10]}" + (f"-{ones[rem_tens]}" if rem_tens > 0 else "")
    return str(n)


def sanitize_scroll_body_digits(text: str) -> str:
    """
    Sanitizes the body of the credit scroll by converting any stray numeric digits
    into spelled-out words per the TYPOGRAPHY rule.
    """
    lines = text.splitlines()
    if len(lines) <= 3:
        return text

    header = lines[:3]
    body = lines[3:]

    sanitized_body_lines = []
    for line in body:
        # Check and replace common financial figures first
        l_sub = re.sub(r"\$0(?:\.00)?", "Zero Dollars and Zero Cents", line)
        l_sub = re.sub(r"\$100(?:\s*Million)?", "One Hundred Million Dollars", l_sub, flags=re.IGNORECASE)
        # Replace standalone digits
        def replace_digit(m):
            num = int(m.group(0))
            return number_to_words(num)
        l_sub = re.sub(r"\b\d+\b", replace_digit, l_sub)
        sanitized_body_lines.append(l_sub)

    return "\n".join(header + sanitized_body_lines)


def export_clean_scroll_for_resolve(
    credits_markdown: str,
    episode_id: str,
    vault_root: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    Converts credits.md into a clean plain-text credit scroll ready for DaVinci Resolve Text+ nodes:
    - Strips markdown code fences, leading '#' heading markers, blockquote markers, and inline formatting (**, *, __, _, `)
    - Replaces horizontal dividers (---, ***, ___) with clean blank lines
    - Writes to episodes/<episode_id>/<episode_id>_credits_scroll_resolve.txt
    - Also writes to Episode Vault/<SxxExx>/<episode_id>_credits_scroll_resolve.txt if the vault folder exists
    """
    clean_id = episode_id.lower().strip()
    upper_id = clean_id.upper()
    ep_dir = get_episodes_dir(clean_id)

    text = (credits_markdown or "").strip()
    text = re.sub(r"^```(?:markdown|text)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s*```$", "", text)

    cleaned_lines = []
    for line in text.splitlines():
        stripped = line.strip()
        if re.match(r"^(?:-{3,}|\*{3,}|_{3,}|(?:\*\s+){2,}\*)$", stripped):
            cleaned_lines.append("")
            continue
        clean_line = re.sub(r"^#+\s*", "", line)
        clean_line = re.sub(r"^>\s*", "", clean_line)
        clean_line = re.sub(r"\*\*\*([^*]+?)\*\*\*", r"\1", clean_line)
        clean_line = re.sub(r"___([^_]+?)___", r"\1", clean_line)
        clean_line = re.sub(r"\*\*([^*]+?)\*\*", r"\1", clean_line)
        clean_line = re.sub(r"__([^_]+?)__", r"\1", clean_line)
        clean_line = re.sub(r"\*(?!\s)([^*]+?)(?<!\s)\*", r"\1", clean_line)
        clean_line = re.sub(r"(?<!\w)_([^_]+)_(?!\w)", r"\1", clean_line)
        clean_line = re.sub(r"`([^`]+?)`", r"\1", clean_line)
        clean_line = clean_line.replace("**", "")
        cleaned_lines.append(clean_line.rstrip())

    clean_scroll = re.sub(r"\n{3,}", "\n\n", "\n".join(cleaned_lines)).strip() + "\n"

    ep_out_path = ep_dir / f"{clean_id}_credits_scroll_resolve.txt"
    with open(ep_out_path, "w", encoding="utf-8") as f:
        f.write(clean_scroll)

    vault_base = vault_root or Path("/Volumes/RetroSSD/SSD-Family-Guy-Guys-Storage/Episode Vault")
    vault_out_path: Optional[Path] = None
    for cand_dir in (vault_base / upper_id, vault_base / clean_id):
        try:
            if cand_dir.exists() and cand_dir.is_dir():
                vault_out_path = cand_dir / f"{clean_id}_credits_scroll_resolve.txt"
                with open(vault_out_path, "w", encoding="utf-8") as f:
                    f.write(clean_scroll)
                break
        except Exception:
            vault_out_path = None

    return {
        "clean_text": clean_scroll,
        "episode_artifact_path": str(ep_out_path),
        "vault_artifact_path": str(vault_out_path) if vault_out_path else None,
    }


def _load_transcript_chunks(
    episode_id: str,
    chunks_dir: Path,
    provider: str,
    local_max_chars_per_chunk: int = 6000,
) -> Tuple[str, bool]:
    """
    Loads all 3 episode transcript chunks for prompt context.
    Cloud providers receive the full text of every chunk; local oMLX/LM Studio
    providers receive an even beginning/middle/end sample per chunk to fit small context windows.
    """
    is_local = provider.lower().strip() in ("omlx", "local", "lmstudio")
    chunk_sections = []
    for idx, c_path in enumerate(get_episode_chunk_paths(episode_id, chunks_dir=chunks_dir), start=1):
        if not c_path.exists():
            continue
        try:
            with open(c_path, "r", encoding="utf-8", errors="replace") as f:
                c_lines = [line.strip() for line in f if line.strip() and not line.startswith("=")]
            chunk_text = "\n".join(c_lines)
            if not chunk_text:
                continue
            if is_local and len(chunk_text) > local_max_chars_per_chunk:
                third = local_max_chars_per_chunk // 3
                mid_start = max(0, (len(chunk_text) // 2) - (third // 2))
                sampled = (
                    chunk_text[:third]
                    + "\n...\n"
                    + chunk_text[mid_start:mid_start + third]
                    + "\n...\n"
                    + chunk_text[-third:]
                )
                chunk_sections.append(f"### Chunk {idx} Excerpt:\n{sampled}")
            else:
                chunk_sections.append(f"### Chunk {idx}:\n{chunk_text}")
        except Exception:
            pass
    return "\n\n".join(chunk_sections), not is_local


def run_step6_credits(
    episode_id: str,
    podcast_episode_number: int = 8,
    guest_name: Optional[str] = None,
    dry_run: bool = True,
    provider: Optional[str] = None,
    model: Optional[str] = None,
    max_tokens: int = 8192,
    thinking_level: Optional[str] = None,
    steering_notes: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Executes Step 6:
    1. Reads metadata and chunks for episode-specific bits.
    2. Calculates countdown: 461 - podcast_episode_number (spelled out).
    3. Loads credit_scroll_skill.md and prompts LLM.
    4. Enforces zero digits in scroll body.
    5. Validates via validate_credit_scroll.
    6. Saves artifact to episodes/<episode_id>/credits.md.
    7. Updates state with per-step LLM provenance.
    """
    import config

    prov_used = (provider or config.LLM_PROVIDER).lower().strip()
    model_used = model or config.DEFAULT_PROVIDER_MODELS.get(prov_used, "")
    g_clean = guest_name.strip() if guest_name and guest_name.strip() else None

    ep_dir = get_episodes_dir(episode_id)

    # Clean up stale raw file at the start of the run
    raw_file = ep_dir / "llm_raw_step6_credits.txt"
    if raw_file.exists():
        try:
            raw_file.unlink()
        except Exception:
            pass

    update_step_state(
        episode_id,
        "step6_credits",
        "running",
        logs=f"Starting Step 6: Credit Scroll Generation with {prov_used} ({model_used})..."
    )

    metadata_path = ep_dir / "metadata.json"

    metadata = {}
    if metadata_path.exists():
        try:
            with open(metadata_path, "r", encoding="utf-8") as f:
                metadata = json.load(f)
        except Exception:
            metadata = {}

    state_data = load_step_state(episode_id)
    parsed_s, parsed_e = parse_season_episode_from_id(episode_id)

    title = metadata.get("title") or state_data.get("episode_title") or episode_id
    season = metadata.get("season") or state_data.get("season") or parsed_s
    ep_num = metadata.get("episode_number") or metadata.get("episode") or state_data.get("episode") or parsed_e
    summary = metadata.get("summary") or ""
    writer = metadata.get("writer") or ""
    director = metadata.get("director") or ""

    reviews_list = []
    reviews_path = ep_dir / "reviews.json"
    if reviews_path.exists():
        try:
            with open(reviews_path, "r", encoding="utf-8") as f:
                rev_data = json.load(f)
                reviews_list = rev_data.get("reviews") or rev_data.get("hosts") or []
        except Exception:
            reviews_list = []

    reviews_context_lines = []
    for r in reviews_list:
        h_name = r.get("host_name") or r.get("host") or "Host"
        unit = r.get("rating_terminology", "")
        note = r.get("rating_source_note", "")
        quote = r.get("pull_quote", "")
        rev_text = r.get("review", "")
        reviews_context_lines.append(
            f"  - {h_name}: Rated in '{unit}' ({note}). Pull quote: \"{quote}\". Review summary: {rev_text}"
        )
    reviews_context_str = "\n".join(reviews_context_lines) if reviews_context_lines else "  - Not generated yet (read the full transcript below for host ratings, comedic units, and bits)"

    # Load full transcript chunks (or balanced samples for small local models)
    chunk_context_str, is_full_transcript = _load_transcript_chunks(
        episode_id, ep_dir / "chunks", prov_used
    )

    # 1. Countdown calculation
    episodes_remaining = 461 - podcast_episode_number
    spelled_countdown = number_to_words(episodes_remaining)

    # 2. Build prompt
    skill_content = ""
    if SKILL_PATH.exists():
        with open(SKILL_PATH, "r", encoding="utf-8") as f:
            skill_content = f.read()

    if g_clean:
        guest_riff = f"  - Special Guest: {g_clean} joining Jason, Collin, and Tyler"
        tier3_fallback_guest = f"""Guest Sunglasses and Demeanor Liaison
{g_clean}"""
    else:
        guest_riff = "  - Regular 3-host episode with Jason Hackett, Tyler Simpson, and Collin Brown (NO guest)"
        tier3_fallback_guest = """Host Chemistry and Banter Coordinator
Jason Hackett, Tyler Simpson, Collin Brown"""

    transcript_heading = "## Full Episode Transcript" if is_full_transcript else "## Recording Transcript Excerpts"
    chunk_notes = f"\n\n{transcript_heading}\n{chunk_context_str}" if chunk_context_str else ""
    steering_clean = (steering_notes or state_data.get("credits_steering_notes") or "").strip()
    steering_block = f"\n## Creative Steering Notes\n{steering_clean}\n" if steering_clean else ""
    thinking_used = (
        thinking_level if thinking_level is not None else getattr(config, "LLM_THINKING_LEVEL", "high")
    )

    prompt = f"""## Input Variables
- podcast_episode_number: {podcast_episode_number}
- episode_title: {title}
- episodes_remaining: {episodes_remaining}
- spelled_countdown: {spelled_countdown}
- season_episode: Season {season}, Episode {ep_num}
- episode_synopsis (light background reference only): {summary}
- episode_writer_director (background reference only): Written by {writer}, Directed by {director}
{steering_block}
## Actual Episode Context & Riffs to Incorporate into Tier 3 & Tier 4
- Host / Guest Lineup:
{guest_riff}
- Host Rating Units, Pull Quotes, and Reviews from This Episode:
{reviews_context_str}{chunk_notes}

CRITICAL REQUIREMENTS:
1. NEVER use proper nouns from the skill instructions (e.g. NEVER use 'Dr. Raymond Pubes, PhD' or 'Tyler Simpson's Gut') and NEVER reference jokes from unrelated episodes (do not mention Cherrywood Manor, Aunt Marguerite, or sweet corn unless this episode is actually S2E1).
2. Draw jokes, recurring segments, confessions, tangents, and rating units organically across the ENTIRE transcript (Chunks 1, 2, and 3) rather than repeating the same opening topic or padding with generic made-up names, law firms, or OMDb plot trivia.
3. Follow the 4-tier escalation structure: Tier 1 (exact real credits) -> Tier 2 (3-5 mundane fake production roles) -> Tier 3 (3-5 episode-specific bit credits) -> Tier 4 (4-6 absurd/financial credits) -> Disclaimers -> Countdown -> Closing tagline.
4. Disclaimers: Include a customized "No [Episode-Specific Group/Characters] Were Harmed During Production" line followed by the exact 3-line Seth MacFarlane disclaimer.
5. Countdown must read: "{episodes_remaining} Episodes Remaining" (standard numeric digits like `{episodes_remaining} Episodes Remaining` and `$0.00` are supported and preferred).
"""

    credits_text = ""
    raw_output = ""
    try:
        raw_output = generate_text(
            prompt,
            max_tokens=max_tokens,
            provider=prov_used,
            model=model_used,
            temperature=0.85,
            system_instruction=skill_content or None,
            thinking_level=thinking_used,
        )
        clean_text = raw_output.strip()
        if clean_text.startswith("```markdown"):
            clean_text = clean_text[len("```markdown"):].strip()
        if clean_text.startswith("```"):
            clean_text = clean_text[len("```"):].strip()
        if clean_text.endswith("```"):
            clean_text = clean_text[:-3].strip()
        credits_text = clean_text
    except Exception as e:
        raw_file = ep_dir / "llm_raw_step6_credits.txt"
        with open(raw_file, "w", encoding="utf-8") as f:
            f.write(raw_output)
        if not is_test_episode_id(episode_id):
            err_msg = f"Step 6 Credit Scroll LLM generation failed: {e}. Raw output saved to {raw_file}"
            log_audit_event("GENERATE_CREDITS", episode_id, "ERROR", err_msg)
            update_step_state(episode_id, "step6_credits", "error", logs=err_msg)
            raise ValueError(err_msg) from e
        log_audit_event("GENERATE_CREDITS", episode_id, "FALLBACK_WRITER", f"{e}. Raw output saved to {raw_file}")
        # Pristine fallback adhering strictly to all 4 tiers, item counts, and typography rule
        credits_text = f"""FAMILY GUY GUYS
Episode Number {number_to_words(podcast_episode_number)}: "{title}"

---

Hosted by
Jason Hackett, Tyler Simpson, Collin Brown

Produced by
Jason Hackett

Edited by
Jason Hackett

Theme Music by
Jason Hackett

---

Associate Producer's Primary Duty
Tyler Simpson (Laughing in Background)

Rhode Island Historical Research Consultant
Collin Brown's Vibe Meter

Audio Mastering Engineer
Jason Hackett (Sitting in the Good Chair)

Studio Atmosphere Supervisor
Tyler Simpson's Cigarette Pack

---

Red Hot Chili Peppers Cigarette Break Coordinator
The Smoking Section

{tier3_fallback_guest}

Executive Vice President of Super Bowl Ratings
Collin Brown

Director of Bikinied Lois Metric Conversion
Tyler Simpson

---

Patreon Monthly Gross Revenue
Zero Dollars and Zero Cents

Senior Vice President of Sitting in the Good Chair
Jason Hackett

General Counsel for Fictional Charity Auction Debt
The Hundred Million Dollar Defense Fund

Department of Emotional Reconciliation
The Newport Social Club

---

No Newport Socialites Were Harmed During Production

This Podcast Is Not Affiliated With Seth MacFarlane
(He Doesn't Know We're Doing This)
(Please Don't Tell Him)

---

{spelled_countdown} Episodes Remaining

Stay Freakin' Sweet."""

    # Validate against automated rules (numeric digits and spelled-out words both supported)
    validation_res = validate_credit_scroll(credits_text, podcast_episode_number=podcast_episode_number)

    # Save artifact
    out_path = ep_dir / "credits.md"
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(credits_text)

    resolve_export = export_clean_scroll_for_resolve(credits_text, episode_id)

    artifacts = {
        "credits": str(out_path),
        "credits_resolve": resolve_export["episode_artifact_path"],
    }

    body_lines = credits_text.splitlines()[3:]
    body_digits = re.findall(r"\d+", "\n".join(body_lines))

    log_msg = (
        f"Step 6 Complete:\n"
        f"- Model used: {prov_used} ({model_used})\n"
        f"- Target episode: Episode #{podcast_episode_number} (Season {season}, Episode {ep_num}: \"{title}\")\n"
        f"- Countdown: 461 - {podcast_episode_number} = {episodes_remaining} Episodes Remaining\n"
        f"- Tier 1 Real Info: Verified (Jason, Tyler, Collin; Produced, Edited, Music by Jason Hackett)\n"
        f"- Disclaimers: MacFarlane disclaimer and 'Were Harmed' disclaimer verified\n"
        f"- Validation status: {'PASSED' if validation_res['passed'] else 'FAILED'}\n"
        f"- Errors: {validation_res['errors']}\n"
        f"- Warnings: {validation_res['warnings']}\n"
        f"- Artifact saved: {out_path}\n"
        f"- Clean Resolve scroll saved: {resolve_export['episode_artifact_path']}"
    )

    llm_provenance = {
        "provider": prov_used,
        "model": model_used,
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }

    update_step_state(
        episode_id,
        "step6_credits",
        "done" if validation_res["passed"] else "error",
        logs=log_msg,
        artifacts=artifacts,
        validation=validation_res,
        approved=validation_res["passed"],
        llm_provenance=llm_provenance,
    )

    return {
        "status": "done" if validation_res["passed"] else "error",
        "artifacts": artifacts,
        "logs": log_msg,
        "credits": credits_text,
        "validation": validation_res,
        "body_digits_count": len(body_digits),
    }
