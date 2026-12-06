"""
glossary_spotter.py — Scans episode transcript turns against official glossary-data.json entries
to identify recurring bits, catchphrases, and comedic frameworks mentioned in the episode.
"""
import json
import re
from pathlib import Path
from typing import Dict, Any, List, Optional

from pipeline.state import parse_season_episode_from_id

DEFAULT_GLOSSARY_PATH = Path(__file__).resolve().parent.parent.parent / "glossary-data.json"


def _add_candidate(candidates: List[str], phrase: str) -> None:
    cleaned = (phrase or "").strip().strip(" \"'?!.,")
    # Preserve trailing apostrophe if the original stripped text ended with one (e.g. "Are We Spoonin'")
    raw_stripped = (phrase or "").strip().strip(" \"?!.,")
    if raw_stripped.endswith("'") and not cleaned.endswith("'"):
        cleaned = raw_stripped
    if len(cleaned) >= 3:
        candidates.append(cleaned)


def _build_search_patterns(entry: Dict[str, Any]) -> List[re.Pattern]:
    """Builds case-insensitive regex patterns for a glossary entry's term and aliases."""
    candidates: List[str] = []
    raw_term = (entry.get("term") or "").strip()
    if raw_term:
        # Keep parenthetical text if >= 4 chars (e.g. "Jokes Per Minute" from "JPM (Jokes Per Minute)")
        for paren_match in re.findall(r"\(([^)]+)\)", raw_term):
            p_inner = paren_match.strip().strip(" \"'?!.,")
            if len(p_inner) >= 4:
                _add_candidate(candidates, p_inner)

        # Handle slash-separated, "vs.", "&", or parenthetical variants in term names
        base_no_parens = re.sub(r"\s*\(.*?\)", "", raw_term).strip()
        for part in re.split(r"\s*(?:/|\bvs\.?|&)\s*", base_no_parens, flags=re.IGNORECASE):
            raw_part = part.strip().strip(" \"?!.,")
            if len(raw_part) >= 3:
                candidates.append(raw_part)
                # Strip leading "The " if remainder is >= 4 chars
                if raw_part.lower().startswith("the ") and len(raw_part[4:].strip()) >= 4:
                    candidates.append(raw_part[4:].strip())
                # Also add spaced/unspaced compound variants (e.g. "Structurehead" <-> "Structure head")
                if " " not in raw_part and raw_part.lower().endswith("head"):
                    stem = raw_part[:-4]
                    if len(stem) >= 3:
                        candidates.append(f"{stem} head")

    # Parse `aka` string (e.g. "Gaghead", "includes Pud", "Mentap Moment / Mentating")
    raw_aka = entry.get("aka")
    if isinstance(raw_aka, str) and raw_aka.strip():
        for part in re.split(r"\s*(?:/|,|;)\s*", raw_aka.strip()):
            a_clean = re.sub(r"^includes\s+", "", part.strip(), flags=re.IGNORECASE)
            a_clean = a_clean.strip(" \"?!.,")
            if len(a_clean) >= 3:
                candidates.append(a_clean)

    # Also support `aliases` list if present
    for alias in entry.get("aliases") or []:
        a_clean = str(alias).strip().strip(" \"?!.,")
        if len(a_clean) >= 3:
            candidates.append(a_clean)

    patterns: List[re.Pattern] = []
    seen = set()
    for cand in candidates:
        key = cand.lower()
        if key in seen:
            continue
        seen.add(key)
        # Allow optional plural 's' and flexible spaces/hyphens; use word-character lookarounds
        # so terms ending in apostrophe (e.g. "Are We Spoonin'") still match cleanly.
        esc = re.escape(cand)
        esc = esc.replace(r"\ ", r"[\s-]+").replace(r"\-", r"[\s-]+")
        pat = re.compile(rf"(?<!\w){esc}s?(?!\w)", re.IGNORECASE)
        patterns.append(pat)
    return patterns


def scan_transcript_for_glossary_terms(
    turns: List[Dict[str, Any]],
    episode_id: str,
    glossary_path: Optional[Path] = None,
) -> List[Dict[str, Any]]:
    """
    Scans parsed Riverside speaker turns against glossary-data.json entries.
    Returns a list of matched glossary term summaries sorted by first appearance.
    """
    g_path = glossary_path or DEFAULT_GLOSSARY_PATH
    if not g_path.exists():
        return []

    try:
        with open(g_path, "r", encoding="utf-8") as f:
            glossary_doc = json.load(f)
    except Exception:
        return []

    entries = glossary_doc.get("entries") or []
    season_num, ep_num = parse_season_episode_from_id(episode_id)

    hits: List[Dict[str, Any]] = []
    for entry in entries:
        entry_id = entry.get("id", "")
        term_name = entry.get("term", "")
        category = entry.get("category", "")
        patterns = _build_search_patterns(entry)
        if not patterns:
            continue

        match_count = 0
        first_speaker = None
        first_timestamp = None
        first_seconds = None
        first_snippet = None

        for t in turns:
            text = t.get("text") or ""
            if not text:
                continue
            matched_in_turn = False
            for pat in patterns:
                found = list(pat.finditer(text))
                if found:
                    match_count += len(found)
                    matched_in_turn = True
            if matched_in_turn and first_timestamp is None:
                first_speaker = t.get("speaker", "Unknown")
                first_timestamp = t.get("time_str", "00:00.0")
                first_seconds = t.get("start_seconds", 0.0)
                first_snippet = text[:160] + ("..." if len(text) > 160 else "")

        if match_count > 0:
            refs = entry.get("references") or []
            origin = entry.get("origin") or {}
            already_ref = any(
                r.get("season") == season_num and r.get("episode") == ep_num
                for r in refs
                if isinstance(r, dict)
            ) or (origin.get("season") == season_num and origin.get("episode") == ep_num)

            hits.append({
                "id": entry_id,
                "term": term_name,
                "category": category,
                "count": match_count,
                "first_speaker": first_speaker,
                "first_timestamp": first_timestamp,
                "first_seconds": first_seconds,
                "snippet": first_snippet,
                "already_referenced_for_episode": already_ref,
            })

    hits.sort(key=lambda h: (h.get("first_seconds") or 0.0, h.get("term") or ""))
    return hits
