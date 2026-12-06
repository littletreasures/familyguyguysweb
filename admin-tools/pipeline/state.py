"""
state.py — Per-episode state persistence and checklist management for Mission Control.
State files are stored at: admin-tools/state/<episode_id>.json
Artifacts are stored at: episodes/<episode_id>/
"""
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Any, Optional

STATE_DIR = Path(__file__).resolve().parent.parent / "state"
DEFAULT_EPISODES_ROOT = Path(__file__).resolve().parent.parent.parent / "episodes"

STEP_NAMES = [
    "step0a_chunking",
    "step0_transcript_prep",
    "step1_metadata",
    "step2_reviews",
    "step3_transcript_publish",
    "step4_thumbnails",
    "step5_youtube",
    "step6_credits",
    "step6b_chapters",
    "step7_feed_sync",
]


def is_test_episode_id(episode_id: str) -> bool:
    """Returns True if the episode ID is a testing fixture (e.g. s02e99, s99e99, *_test)."""
    clean = episode_id.lower().strip()
    if clean in {"s02e99", "s99e99", "s01e99"}:
        return True
    if clean.endswith("_test") or clean.startswith("test_") or "_test_" in clean or "fixture" in clean:
        return True
    return False


def assert_safe_publish(episode_id: str, dry_run: bool) -> None:
    """
    Hard defense-in-depth safety guard:
    Rejects any live database or external production write if the episode ID is a test fixture.
    """
    if not dry_run and is_test_episode_id(episode_id):
        raise PermissionError(
            f"CRITICAL SAFETY VIOLATION: Episode ID '{episode_id}' is a test fixture and is PERMANENTLY LOCKED "
            "to dry_run=True. Production database writes are strictly forbidden."
        )


def compute_file_hash(file_path: str) -> str:
    """Computes SHA-256 hash of a local file."""
    sha = hashlib.sha256()
    with open(file_path, "rb") as f:
        while chunk := f.read(65536):
            sha.update(chunk)
    return sha.hexdigest()


def get_episodes_dir(episode_id: str, root_dir: Optional[Path] = None) -> Path:
    """Returns and ensures the episode artifact directory: episodes/<episode_id>/"""
    base = root_dir or DEFAULT_EPISODES_ROOT
    ep_dir = base / episode_id.lower().strip()
    ep_dir.mkdir(parents=True, exist_ok=True)
    return ep_dir


def get_state_file_path(episode_id: str) -> Path:
    """Returns path to the state file: admin-tools/state/<episode_id>.json"""
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    return STATE_DIR / f"{episode_id.lower().strip()}.json"


def parse_season_episode_from_id(episode_id: str) -> tuple[int, int]:
    """Extracts (season, episode) from an episode ID like 's02e10' or 's1e4'. Defaults to (2, 1)."""
    import re
    m = re.match(r"^s(\d+)e(\d+)", episode_id.strip(), re.IGNORECASE)
    if m:
        return int(m.group(1)), int(m.group(2))
    return 2, 1


def infer_default_paths(
    episode_id: str,
    season: Optional[int] = None,
    episode: Optional[int] = None,
) -> tuple[str, str]:
    """Infers likely Riverside transcript and Whisper SRT file paths for an episode if they exist on disk."""
    if season is None or episode is None:
        parsed_s, parsed_e = parse_season_episode_from_id(episode_id)
        season = season if season is not None else parsed_s
        episode = episode if episode is not None else parsed_e
    clean_id = episode_id.lower().strip()
    upper_id = clean_id.upper()
    short_id = f"s{season}e{episode}"
    short_upper = short_id.upper()

    vault_root = Path("/Volumes/RetroSSD/SSD-Family-Guy-Guys-Storage/Episode Vault")
    srt_root = Path("/Users/jrhackett/models/whisper/transcripts")

    riverside_candidates = [
        vault_root / clean_id / f"{clean_id}.txt",
        vault_root / upper_id / f"{clean_id}.txt",
        vault_root / upper_id / f"{upper_id}.txt",
        vault_root / short_id / f"{short_id}.txt",
    ]
    riverside_path = ""
    for cand in riverside_candidates:
        try:
            if cand.exists():
                riverside_path = str(cand)
                break
        except Exception:
            pass
    if not riverside_path:
        riverside_path = str(vault_root / clean_id / f"{clean_id}.txt")

    srt_candidates = [
        srt_root / f"{upper_id}Final.srt",
        srt_root / f"{upper_id}full.srt",
        srt_root / f"{clean_id}final.srt",
        srt_root / f"{short_upper}Final.srt",
        vault_root / upper_id / f"{upper_id}Final.srt",
        vault_root / upper_id / f"{upper_id}.srt",
        vault_root / clean_id / f"{clean_id}.srt",
    ]
    srt_path = ""
    for cand in srt_candidates:
        try:
            if cand.exists():
                srt_path = str(cand)
                break
        except Exception:
            pass
    if not srt_path:
        srt_path = str(srt_root / f"{upper_id}Final.srt")

    return riverside_path, srt_path


def _backfill_title_from_metadata_artifact(clean_id: str) -> str:
    """Reads title from episodes/<clean_id>/metadata.json if present on disk."""
    try:
        meta_path = DEFAULT_EPISODES_ROOT / clean_id / "metadata.json"
        if meta_path.exists():
            with open(meta_path, "r", encoding="utf-8") as f:
                meta = json.load(f)
            title = (meta.get("title") or "").strip()
            if title:
                return title
    except Exception:
        pass
    return ""


def _chunks_exist_on_disk(clean_id: str) -> bool:
    """Returns True if chunk 1 already exists in episodes/<clean_id>/chunks/."""
    try:
        chunks_dir = DEFAULT_EPISODES_ROOT / clean_id / "chunks"
        if (chunks_dir / f"{clean_id}chunk_1.txt").exists() or (chunks_dir / "chunk_1.txt").exists():
            return True
    except Exception:
        pass
    return False


def create_initial_state(
    episode_id: str,
    season: Optional[int] = None,
    episode: Optional[int] = None,
    podcast_episode_number: Optional[int] = None,
    episode_title: str = "",
    guest_name: str = "",
    youtube_url: str = "",
    watch_status: str = "published",
    canonical_podcast_url: str = "",
    riverside_transcript_path: str = "",
    srt_path: str = "",
    transcript_intro: str = "",
    transcript_seo_description: str = "",
    dry_run: bool = True,
    llm_provider: Optional[str] = None,
    llm_model: Optional[str] = None,
) -> Dict[str, Any]:
    """Creates a fresh state dictionary for an episode."""
    import config

    parsed_s, parsed_e = parse_season_episode_from_id(episode_id)
    if season is None:
        season = parsed_s
    if episode is None:
        episode = parsed_e
    if podcast_episode_number is None:
        podcast_episode_number = (7 + episode) if season == 2 else episode

    if not riverside_transcript_path or not srt_path:
        def_riv, def_srt = infer_default_paths(episode_id, season, episode)
        riverside_transcript_path = riverside_transcript_path or def_riv
        srt_path = srt_path or def_srt

    # Enforce test episode locked to dry_run
    if is_test_episode_id(episode_id):
        dry_run = True

    default_prov = llm_provider or getattr(config, "LLM_PROVIDER", "gemini")
    default_mod = llm_model or getattr(config, "DEFAULT_PROVIDER_MODELS", {}).get(default_prov, "gemini-4-argon")
    default_thinking = getattr(config, "LLM_THINKING_LEVEL", "high")

    steps = {}
    for step in STEP_NAMES:
        steps[step] = {
            "status": "pending",  # pending | running | done | error | skipped
            "updated_at": None,
            "logs": "",
            "artifacts": {},
            "validation": {"passed": True, "errors": [], "warnings": []},
            "approved": False,
            "llm_provenance": None,
        }

    return {
        "episode_id": episode_id.lower().strip(),
        "season": season,
        "episode": episode,
        "podcast_episode_number": podcast_episode_number,
        "episode_title": episode_title,
        "guest_name": guest_name,
        "youtube_url": youtube_url,
        "watch_status": watch_status,
        "canonical_podcast_url": canonical_podcast_url,
        "riverside_transcript_path": riverside_transcript_path,
        "srt_path": srt_path,
        "transcript_intro": transcript_intro,
        "transcript_seo_description": transcript_seo_description,
        "dry_run": dry_run,
        "llm_provider": default_prov,
        "llm_model": default_mod,
        "llm_thinking_level": default_thinking,
        "youtube_steering_notes": "",
        "credits_steering_notes": "",
        "source_metadata": {},
        "created_at": datetime.now(timezone.utc).isoformat(),
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "steps": steps,
    }


def load_episode_state(episode_id: str) -> Dict[str, Any]:
    """Loads existing state or initializes a new state dictionary."""
    clean_id = episode_id.lower().strip()
    path = get_state_file_path(clean_id)
    if path.exists():
        try:
            with open(path, "r", encoding="utf-8") as f:
                state = json.load(f)
            # Enforce test fixture lock
            if is_test_episode_id(clean_id):
                state["dry_run"] = True
            state.setdefault("canonical_podcast_url", "")
            state.setdefault("youtube_url", "")
            state.setdefault("watch_status", "published")
            state.setdefault("transcript_intro", "")
            state.setdefault("transcript_seo_description", "")
            state.setdefault("llm_thinking_level", getattr(config, "LLM_THINKING_LEVEL", "high"))
            state.setdefault("youtube_steering_notes", "")
            state.setdefault("credits_steering_notes", "")
            if not (state.get("episode_title") or "").strip():
                backfilled_title = _backfill_title_from_metadata_artifact(clean_id)
                if backfilled_title:
                    state["episode_title"] = backfilled_title
            # Upgrade deprecated default model in saved state selector
            if state.get("llm_provider") == "gemini" and state.get("llm_model") in {
                "gemini-3.7-flash",
                "gemini-2.5-pro",
                "gemini-2.5-flash",
                "gemini-1.5-pro",
                "gemini-1.5-flash",
            }:
                state["llm_model"] = "gemini-4-argon"
            if "steps" not in state:
                state["steps"] = {}
            for step in STEP_NAMES:
                if step not in state["steps"]:
                    state["steps"][step] = {
                        "status": "pending",
                        "updated_at": None,
                        "logs": "",
                        "artifacts": {},
                        "validation": {"passed": True, "errors": [], "warnings": []},
                        "approved": False,
                    }
            if state["steps"]["step0a_chunking"].get("status") == "pending" and _chunks_exist_on_disk(clean_id):
                state["steps"]["step0a_chunking"]["status"] = "done"
            return state
        except Exception:
            pass
    init_state = create_initial_state(clean_id)
    if not (init_state.get("episode_title") or "").strip():
        backfilled_title = _backfill_title_from_metadata_artifact(clean_id)
        if backfilled_title:
            init_state["episode_title"] = backfilled_title
    if _chunks_exist_on_disk(clean_id):
        init_state["steps"]["step0a_chunking"]["status"] = "done"
    return init_state


def reset_step_state(episode_id: str) -> Dict[str, Any]:
    """Resets an episode's state file back to initial state and saves it."""
    clean_id = episode_id.lower().strip()
    fresh = create_initial_state(clean_id)
    save_episode_state(clean_id, fresh)
    return fresh


def save_episode_state(episode_id: str, state: Dict[str, Any]) -> None:
    """Persists state dictionary to disk atomically."""
    clean_id = episode_id.lower().strip()
    if is_test_episode_id(clean_id):
        state["dry_run"] = True
    path = get_state_file_path(clean_id)
    state["updated_at"] = datetime.now(timezone.utc).isoformat()
    tmp_path = path.with_suffix(".tmp")
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=2)
    tmp_path.replace(path)


def update_step_state(
    episode_id: str,
    step_name: str,
    status: str,
    logs: str = "",
    artifacts: Optional[Dict[str, str]] = None,
    validation: Optional[Dict[str, Any]] = None,
    approved: Optional[bool] = None,
    source_metadata: Optional[Dict[str, Any]] = None,
    llm_provenance: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Updates a single step's execution state and saves immediately."""
    state = load_episode_state(episode_id)
    step_data = state["steps"].get(step_name, {})
    step_data["status"] = status
    step_data["updated_at"] = datetime.now(timezone.utc).isoformat()
    if logs:
        step_data["logs"] = logs
    if artifacts is not None:
        step_data.setdefault("artifacts", {}).update(artifacts)
    if validation is not None:
        step_data["validation"] = validation
    if approved is not None:
        step_data["approved"] = approved
    if source_metadata is not None:
        state.setdefault("source_metadata", {}).update(source_metadata)
    if llm_provenance is not None:
        prov_entry = {
            "provider": llm_provenance.get("provider"),
            "model": llm_provenance.get("model"),
            "generated_at": llm_provenance.get("generated_at") or datetime.now(timezone.utc).isoformat(),
        }
        if llm_provenance.get("humanizer") is not None:
            prov_entry["humanizer"] = llm_provenance["humanizer"]
        step_data["llm_provenance"] = prov_entry

    state["steps"][step_name] = step_data
    save_episode_state(episode_id, state)
    return state


load_step_state = load_episode_state
save_step_state = save_episode_state
