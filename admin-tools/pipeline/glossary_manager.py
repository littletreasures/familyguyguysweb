"""
glossary_manager.py — Manages canonical glossary-data.json updates from Episode Mission Control:
- Syncs spotted episode references from glossary_hits.json into glossary-data.json
- Validates and adds/updates glossary entries (with test-episode write protection)
- Runs the /humanizer skill pass on new or edited glossary definitions
- Uses LLM + /humanizer to suggest brand-new glossary entries from episode transcript chunks
"""
import json
import os
import re
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from llm_client import _extract_json, generate_text
from pipeline.state import (
    get_episodes_dir,
    is_test_episode_id,
    parse_season_episode_from_id,
)
from pipeline.step5_youtube import (
    _strip_markdown_fences,
    load_humanizer_skill,
    parse_humanizer_response,
)
from pipeline.step6_credits import _load_transcript_chunks

DEFAULT_GLOSSARY_PATH = Path(__file__).resolve().parent.parent.parent / "glossary-data.json"
ID_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
FORBIDDEN_PUNCTUATION_RE = re.compile(r"[—–“”‘’]|--")


def load_glossary_data(glossary_path: Optional[Path] = None) -> Dict[str, Any]:
    """Loads canonical glossary-data.json from disk."""
    g_path = Path(glossary_path) if glossary_path else DEFAULT_GLOSSARY_PATH
    if not g_path.exists():
        raise FileNotFoundError(f"Glossary data file not found: {g_path}")
    with open(g_path, "r", encoding="utf-8") as f:
        doc = json.load(f)
    if not isinstance(doc, dict) or not isinstance(doc.get("entries"), list):
        raise ValueError(f"Invalid glossary-data.json structure at {g_path}")
    return doc


def save_glossary_data(doc: Dict[str, Any], glossary_path: Optional[Path] = None) -> Path:
    """Atomically writes validated glossary data back to glossary-data.json."""
    g_path = Path(glossary_path) if glossary_path else DEFAULT_GLOSSARY_PATH
    if not isinstance(doc, dict) or not isinstance(doc.get("categories"), list) or not isinstance(doc.get("entries"), list):
        raise ValueError("Cannot save invalid glossary document structure.")

    g_path.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(doc, indent=2, ensure_ascii=False) + "\n"
    fd, tmp_name = tempfile.mkstemp(prefix=".glossary_", suffix=".json", dir=str(g_path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as tmp_f:
            tmp_f.write(serialized)
        os.replace(tmp_name, g_path)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise
    return g_path


def slugify_glossary_id(term: str) -> str:
    """Converts a glossary term into a kebab-case slug matching ^[a-z0-9]+(?:-[a-z0-9]+)*$."""
    clean = (term or "").strip().lower()
    clean = clean.replace("'", "").replace("’", "")
    clean = re.sub(r"[^a-z0-9]+", "-", clean)
    return clean.strip("-")


def normalize_glossary_definition(text: str) -> str:
    """
    Cleans markdown fences, normalizes curly quotes to straight quotes,
    and replaces em/en/double-hyphen dashes with spaced single hyphens.
    Preserves intentional single newline breaks.
    """
    clean = _strip_markdown_fences(text).replace("\r\n", "\n").replace("\r", "\n").strip()
    clean = (
        clean.replace("“", '"')
        .replace("”", '"')
        .replace("‘", "'")
        .replace("’", "'")
    )
    lines = []
    for line in clean.split("\n"):
        l_norm = re.sub(r"\s*(?:—|–|--+)\s*", " - ", line)
        l_norm = re.sub(r" {2,}", " ", l_norm).strip()
        lines.append(l_norm)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def _validate_episode_ref(ref: Any, label: str, errors: List[str]) -> None:
    if not isinstance(ref, dict):
        errors.append(f"{label} must be an object.")
        return
    season = ref.get("season")
    episode = ref.get("episode")
    if not isinstance(season, int) or isinstance(season, bool) or season < 1:
        errors.append(f"{label}.season must be an integer >= 1.")
    if not isinstance(episode, int) or isinstance(episode, bool) or episode < 1:
        errors.append(f"{label}.episode must be an integer >= 1.")
    for opt_field in ("timestamp", "note"):
        if opt_field in ref and ref[opt_field] is not None:
            if not isinstance(ref[opt_field], str) or not ref[opt_field].strip():
                errors.append(f"{label}.{opt_field} must be a non-empty string when present.")


def validate_glossary_entry(
    entry: Dict[str, Any],
    existing_ids: Optional[Set[str]] = None,
    valid_categories: Optional[Set[str]] = None,
    allow_update: bool = False,
) -> Dict[str, Any]:
    """Validates a glossary entry against canonical schema and /humanizer punctuation rules."""
    errors: List[str] = []
    warnings: List[str] = []

    if valid_categories is None:
        try:
            doc = load_glossary_data()
            valid_categories = {c.get("name", "") for c in doc.get("categories") or [] if c.get("name")}
        except Exception:
            valid_categories = set()

    entry_id = str(entry.get("id") or "").strip()
    if not entry_id or not ID_RE.match(entry_id):
        errors.append("id must be kebab-case matching ^[a-z0-9]+(?:-[a-z0-9]+)*$.")
    elif not allow_update and existing_ids and entry_id in existing_ids:
        errors.append(f"Glossary entry id '{entry_id}' already exists.")

    term = str(entry.get("term") or "").strip()
    if not term:
        errors.append("term must be a non-empty string.")

    category = str(entry.get("category") or "").strip()
    if not category:
        errors.append("category must be a non-empty string.")
    elif valid_categories and category not in valid_categories:
        errors.append(f"category '{category}' is not one of the canonical categories.")

    definition = str(entry.get("definition") or "").strip()
    if not definition:
        errors.append("definition must be a non-empty string.")
    else:
        bad_chars = FORBIDDEN_PUNCTUATION_RE.findall(definition)
        if bad_chars:
            unique_bad = ", ".join(sorted(set(bad_chars)))
            errors.append(
                f"definition contains disallowed AI/typographic punctuation ({unique_bad}). "
                "Use straight quotes and remove em/en/double-hyphen dashes."
            )

    if "aka" in entry and entry["aka"] is not None:
        if not isinstance(entry["aka"], str) or not entry["aka"].strip():
            errors.append("aka must be a non-empty string when provided.")

    origin = entry.get("origin")
    if origin is not None:
        _validate_episode_ref(origin, "origin", errors)

    refs = entry.get("references")
    if refs is not None:
        if not isinstance(refs, list):
            errors.append("references must be a list.")
        else:
            for idx, ref in enumerate(refs):
                _validate_episode_ref(ref, f"references[{idx}]", errors)

    return {
        "passed": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
    }


def _refresh_episode_hits_flags(
    episode_id: str,
    doc: Dict[str, Any],
) -> None:
    """Updates already_referenced_for_episode flags in episodes/<episode_id>/glossary_hits.json if present."""
    clean_id = episode_id.lower().strip()
    hits_path = get_episodes_dir(clean_id) / "glossary_hits.json"
    if not hits_path.exists():
        return
    try:
        hits = json.loads(hits_path.read_text(encoding="utf-8"))
        if not isinstance(hits, list):
            return
    except Exception:
        return

    season_num, ep_num = parse_season_episode_from_id(clean_id)
    entry_map = {e.get("id"): e for e in doc.get("entries") or [] if isinstance(e, dict)}
    for hit in hits:
        if not isinstance(hit, dict):
            continue
        entry = entry_map.get(hit.get("id"))
        if not entry:
            continue
        origin = entry.get("origin") or {}
        refs = entry.get("references") or []
        already_ref = (
            isinstance(origin, dict)
            and origin.get("season") == season_num
            and origin.get("episode") == ep_num
        ) or any(
            isinstance(r, dict) and r.get("season") == season_num and r.get("episode") == ep_num
            for r in refs
        )
        hit["already_referenced_for_episode"] = already_ref

    hits_path.write_text(json.dumps(hits, indent=2) + "\n", encoding="utf-8")


def apply_episode_references_to_glossary(
    episode_id: str,
    selections: List[Dict[str, Any]],
    glossary_path: Optional[Path] = None,
    dry_run: bool = False,
) -> Dict[str, Any]:
    """
    Appends (or updates note/timestamp on) spotted episode references into glossary-data.json.
    Refuses live writes when episode_id is a test fixture.
    """
    clean_id = episode_id.lower().strip()
    if not dry_run and is_test_episode_id(clean_id):
        raise ValueError(
            f"BLOCKED: Episode '{episode_id}' is a test fixture and cannot write to glossary-data.json."
        )

    g_path = Path(glossary_path) if glossary_path else DEFAULT_GLOSSARY_PATH
    doc = load_glossary_data(g_path)
    season_num, ep_num = parse_season_episode_from_id(clean_id)

    entry_by_id = {e.get("id"): e for e in doc.get("entries") or [] if isinstance(e, dict)}
    added: List[str] = []
    updated: List[str] = []
    skipped: List[str] = []

    for sel in selections:
        eid = str(sel.get("id") or "").strip()
        if not eid:
            continue
        entry = entry_by_id.get(eid)
        if not entry:
            skipped.append(eid)
            continue

        ts_clean = str(sel.get("timestamp") or "").strip() or None
        note_clean = str(sel.get("note") or "").strip() or None

        origin = entry.get("origin")
        refs = entry.setdefault("references", [])
        existing_ref = next(
            (
                r
                for r in refs
                if isinstance(r, dict) and r.get("season") == season_num and r.get("episode") == ep_num
            ),
            None,
        )

        same_as_origin = (
            isinstance(origin, dict)
            and origin.get("season") == season_num
            and origin.get("episode") == ep_num
            and (not ts_clean or ts_clean == origin.get("timestamp"))
            and (not note_clean or note_clean == origin.get("note"))
        )
        if same_as_origin and existing_ref is None:
            skipped.append(eid)
            continue

        if existing_ref is not None:
            changed = False
            if ts_clean and existing_ref.get("timestamp") != ts_clean:
                existing_ref["timestamp"] = ts_clean
                changed = True
            if note_clean and existing_ref.get("note") != note_clean:
                existing_ref["note"] = note_clean
                changed = True
            if changed:
                updated.append(eid)
            else:
                skipped.append(eid)
            continue

        new_ref: Dict[str, Any] = {
            "season": season_num,
            "episode": ep_num,
        }
        if ts_clean:
            new_ref["timestamp"] = ts_clean
        if note_clean:
            new_ref["note"] = note_clean

        refs.append(new_ref)
        refs.sort(key=lambda r: (int(r.get("season", 0)), int(r.get("episode", 0))))
        added.append(eid)

    if not dry_run and (added or updated):
        save_glossary_data(doc, g_path)
        _refresh_episode_hits_flags(clean_id, doc)

    return {
        "added": added,
        "updated": updated,
        "skipped": skipped,
        "dry_run": dry_run,
        "glossary_path": str(g_path),
    }


def upsert_glossary_entry(
    entry_payload: Dict[str, Any],
    episode_id: Optional[str] = None,
    glossary_path: Optional[Path] = None,
    allow_update: bool = False,
    dry_run: bool = False,
) -> Dict[str, Any]:
    """
    Validates and inserts (or updates when allow_update=True) a glossary entry in glossary-data.json.
    """
    if not dry_run and episode_id and is_test_episode_id(episode_id):
        raise ValueError(
            f"BLOCKED: Episode '{episode_id}' is a test fixture and cannot write to glossary-data.json."
        )

    g_path = Path(glossary_path) if glossary_path else DEFAULT_GLOSSARY_PATH
    doc = load_glossary_data(g_path)
    entries = doc.get("entries") or []
    existing_ids = {e.get("id") for e in entries if isinstance(e, dict) and e.get("id")}
    valid_categories = {c.get("name", "") for c in doc.get("categories") or [] if c.get("name")}

    raw_term = str(entry_payload.get("term") or "").strip()
    raw_id = str(entry_payload.get("id") or "").strip() or slugify_glossary_id(raw_term)

    clean_entry: Dict[str, Any] = {
        "id": raw_id,
        "term": raw_term,
    }
    raw_aka = str(entry_payload.get("aka") or "").strip()
    if raw_aka:
        clean_entry["aka"] = raw_aka

    clean_entry["category"] = str(entry_payload.get("category") or "").strip()
    clean_entry["definition"] = _strip_markdown_fences(str(entry_payload.get("definition") or "")).strip()

    origin = entry_payload.get("origin")
    if isinstance(origin, dict):
        clean_origin: Dict[str, Any] = {
            "season": int(origin["season"]),
            "episode": int(origin["episode"]),
        }
        if str(origin.get("timestamp") or "").strip():
            clean_origin["timestamp"] = str(origin["timestamp"]).strip()
        if str(origin.get("note") or "").strip():
            clean_origin["note"] = str(origin["note"]).strip()
        clean_entry["origin"] = clean_origin
    else:
        clean_entry["origin"] = None

    clean_refs: List[Dict[str, Any]] = []
    for ref in entry_payload.get("references") or []:
        if not isinstance(ref, dict):
            continue
        c_ref: Dict[str, Any] = {
            "season": int(ref["season"]),
            "episode": int(ref["episode"]),
        }
        if str(ref.get("timestamp") or "").strip():
            c_ref["timestamp"] = str(ref["timestamp"]).strip()
        if str(ref.get("note") or "").strip():
            c_ref["note"] = str(ref["note"]).strip()
        clean_refs.append(c_ref)
    clean_refs.sort(key=lambda r: (r["season"], r["episode"]))
    clean_entry["references"] = clean_refs

    validation = validate_glossary_entry(
        clean_entry,
        existing_ids=existing_ids,
        valid_categories=valid_categories,
        allow_update=allow_update,
    )
    if not validation["passed"]:
        raise ValueError(f"Glossary entry validation failed: {'; '.join(validation['errors'])}")

    action = "added"
    existing_idx = next((i for i, e in enumerate(entries) if e.get("id") == raw_id), None)
    if existing_idx is not None:
        if not allow_update:
            raise ValueError(f"Glossary entry id '{raw_id}' already exists.")
        entries[existing_idx] = clean_entry
        action = "updated"
    else:
        entries.append(clean_entry)

    if not dry_run:
        save_glossary_data(doc, g_path)
        if episode_id:
            _refresh_episode_hits_flags(episode_id, doc)

    return {
        "action": action,
        "entry": clean_entry,
        "dry_run": dry_run,
        "glossary_path": str(g_path),
    }


def humanize_glossary_definition(
    term: str,
    draft_definition: str,
    category: str = "",
    aka: str = "",
    provider: Optional[str] = None,
    model: Optional[str] = None,
    thinking_level: Optional[str] = None,
    steering_notes: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Runs the 3-step /humanizer skill pass on a glossary definition so future entries
    match the casual, plain-spoken house style without AI phrasing or dashes.
    """
    import config

    draft_clean = (draft_definition or "").strip()
    if not draft_clean:
        raise ValueError("Cannot run /humanizer on an empty glossary definition.")

    prov_used = (provider or config.LLM_PROVIDER).lower().strip()
    model_used = model or config.DEFAULT_PROVIDER_MODELS.get(prov_used, "")
    thinking_used = (
        thinking_level if thinking_level is not None else getattr(config, "LLM_THINKING_LEVEL", "high")
    )
    humanizer_skill, skill_path = load_humanizer_skill()

    context_lines = [f"- Term: {term.strip()}" if term.strip() else "- Term: (untitled)"]
    if aka.strip():
        context_lines.append(f"- Also known as: {aka.strip()}")
    if category.strip():
        context_lines.append(f"- Category: {category.strip()}")
    if (steering_notes or "").strip():
        context_lines.append(f"- Notes from the writer: {steering_notes.strip()}")

    prompt = (
        "Run the humanizer skill against this podcast glossary definition for Family Guy Guys.\n"
        "Format your response with the three sections from the skill:\n"
        "### First rewrite\n"
        "### Tells that survived the first rewrite\n"
        "### Final rewrite\n\n"
        "Requirements for the final rewrite:\n"
        "- Keep it concise (1 to 3 sentences, plain text only, no bold labels or headings).\n"
        "- Preserve every factual detail, episode/movie reference, host name, and joke.\n"
        "- Use straight quotes only and zero em dashes, en dashes, or double hyphens.\n\n"
        "Entry metadata (context only, do not output as a list):\n"
        + "\n".join(context_lines)
        + f"\n\nDraft definition:\n{draft_clean}"
    )

    raw_output = generate_text(
        prompt,
        max_tokens=2048,
        provider=prov_used,
        model=model_used,
        temperature=0.7,
        system_instruction=humanizer_skill,
        thinking_level=thinking_used,
    )
    parsed = parse_humanizer_response(raw_output)
    final_def = normalize_glossary_definition(parsed.get("final_rewrite") or raw_output)
    if not final_def:
        raise ValueError("Humanizer LLM returned an empty glossary definition.")

    return {
        "definition": final_def,
        "draft": draft_clean,
        "first_rewrite": normalize_glossary_definition(parsed.get("first_rewrite", "")),
        "survived_tells": (parsed.get("survived_tells") or "").strip(),
        "raw_output": raw_output,
        "provider": prov_used,
        "model": model_used,
        "thinking_level": thinking_used,
        "skill_path": str(skill_path),
        "humanized_at": datetime.now(timezone.utc).isoformat(),
    }


def suggest_new_glossary_terms(
    episode_id: str,
    provider: Optional[str] = None,
    model: Optional[str] = None,
    thinking_level: Optional[str] = None,
    run_humanizer: bool = True,
    steering_notes: Optional[str] = None,
    glossary_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    Scans an episode's transcript chunks for brand-new recurring bits, segments, or coined
    terms not yet in glossary-data.json, and optionally runs /humanizer on each suggestion.
    """
    import config

    clean_id = episode_id.lower().strip()
    ep_dir = get_episodes_dir(clean_id)
    chunks_dir = ep_dir / "chunks"
    if not chunks_dir.exists():
        raise FileNotFoundError(f"Chunks directory not found for {clean_id}. Run Step 0a first.")

    prov_used = (provider or config.LLM_PROVIDER).lower().strip()
    model_used = model or config.DEFAULT_PROVIDER_MODELS.get(prov_used, "")
    thinking_used = (
        thinking_level if thinking_level is not None else getattr(config, "LLM_THINKING_LEVEL", "high")
    )

    doc = load_glossary_data(glossary_path)
    categories = [c.get("name", "") for c in doc.get("categories") or [] if c.get("name")]
    existing_entries = doc.get("entries") or []
    existing_ids = {str(e.get("id") or "").lower() for e in existing_entries}
    existing_terms = {str(e.get("term") or "").strip().lower() for e in existing_entries}
    existing_summary = "\n".join(
        f"- {e.get('term')} ({e.get('id')})" for e in existing_entries if e.get("term")
    )

    chunks_summary, _ = _load_transcript_chunks(
        clean_id, chunks_dir, prov_used, local_max_chars_per_chunk=5000
    )
    season_num, ep_num = parse_season_episode_from_id(clean_id)
    steering_block = f"\nSteering notes: {steering_notes.strip()}\n" if (steering_notes or "").strip() else ""

    prompt = f"""Analyze this Family Guy Guys podcast episode transcript (S{season_num}E{ep_num}) and identify up to 5 genuinely NEW recurring bits, coined terms, host nicknames, or named segments that are NOT already in the official glossary.

Existing glossary entries (do NOT suggest any of these or close variants):
{existing_summary}

Allowed categories (pick the single best match for each candidate):
{json.dumps(categories, indent=2)}
{steering_block}
Transcript:
{chunks_summary}

Return ONLY valid JSON in this exact format:
{{
  "candidates": [
    {{
      "term": "Exact Bit or Term Name",
      "aka": "Optional alternate name or empty string",
      "category": "One of the allowed category names",
      "definition": "Plain, concrete 1-2 sentence explanation of what the bit means on the show.",
      "timestamp": "MM:SS or HH:MM:SS from the transcript if clear, else empty string",
      "note": "Short optional context note (e.g. coined during recap), else empty string",
      "evidence_quote": "Short verbatim quote from the transcript showing the bit"
    }}
  ]
}}

If there are no strong new glossary candidates in this episode, return {{"candidates": []}}.
"""

    raw_output = generate_text(
        prompt,
        max_tokens=4096,
        provider=prov_used,
        model=model_used,
        temperature=0.4,
        thinking_level=thinking_used,
    )
    parsed = _extract_json(raw_output)
    raw_candidates = parsed.get("candidates") if isinstance(parsed, dict) else []
    if not isinstance(raw_candidates, list):
        raw_candidates = []

    default_category = categories[0] if categories else "Host Personas, Inside Jokes & Production Slang"
    suggestions: List[Dict[str, Any]] = []

    for cand in raw_candidates:
        if not isinstance(cand, dict):
            continue
        term = str(cand.get("term") or "").strip()
        if not term:
            continue
        cid = slugify_glossary_id(term)
        if not cid or cid in existing_ids or term.lower() in existing_terms:
            continue

        cat = str(cand.get("category") or "").strip()
        if cat not in categories:
            cat = default_category

        aka = str(cand.get("aka") or "").strip()
        draft_def = normalize_glossary_definition(str(cand.get("definition") or ""))
        if not draft_def:
            continue

        final_def = draft_def
        survived_tells = ""
        humanized = False
        if run_humanizer:
            try:
                h_res = humanize_glossary_definition(
                    term=term,
                    draft_definition=draft_def,
                    category=cat,
                    aka=aka,
                    provider=prov_used,
                    model=model_used,
                    thinking_level=thinking_used,
                    steering_notes=steering_notes,
                )
                final_def = h_res["definition"]
                survived_tells = h_res.get("survived_tells", "")
                humanized = True
            except Exception:
                final_def = draft_def

        suggestions.append({
            "id": cid,
            "term": term,
            "aka": aka,
            "category": cat,
            "draft_definition": draft_def,
            "definition": final_def,
            "survived_tells": survived_tells,
            "humanized": humanized,
            "timestamp": str(cand.get("timestamp") or "").strip(),
            "note": str(cand.get("note") or "").strip(),
            "evidence_quote": str(cand.get("evidence_quote") or "").strip(),
        })

    out_path = ep_dir / "glossary_suggestions.json"
    out_doc = {
        "episode_id": clean_id,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "provider": prov_used,
        "model": model_used,
        "humanized": run_humanizer,
        "candidates": suggestions,
    }
    out_path.write_text(json.dumps(out_doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    return {
        "suggestions": suggestions,
        "artifact_path": str(out_path),
        "provider": prov_used,
        "model": model_used,
        "humanized": run_humanizer,
    }
