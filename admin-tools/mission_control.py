"""
mission_control.py — Streamlit UI for Episode Mission Control.
Provides a single-screen per-episode publishing pipeline:
- Persistent checklist loaded from admin-tools/state/<episode_id>.json
- Single episode intake form (Riverside transcript + Final SRT) with real-time file existence pills
- Pre-Edit Chunking (Step 0a) decoupled from Final-Edit SRT Alignment (Step 0b)
- Run Pre-Edit Pipeline (0a -> 1 -> 6 -> 2) & Run Full Pipeline buttons
- Individual Step Run / Re-run buttons + External LLM Prompt Builder & Paste-Back Validator
- Live machine-checkable validator banners for YouTube description, credit scroll, reviews
- DaVinci Resolve Clean Credit Scroll Export + Official Glossary Term Spotter
- Explicit gated production publish semantics (per-step and global replay)
"""
import html
import json
import os
import re
import subprocess
from pathlib import Path
from typing import Dict, Any, Optional

import streamlit as st

import config
from llm_client import get_available_models
from pipeline.state import (
    load_step_state,
    save_step_state,
    update_step_state,
    get_episodes_dir,
    is_test_episode_id,
    assert_safe_publish,
    compute_file_hash,
    infer_default_paths,
    parse_season_episode_from_id,
)
from pipeline.step0_transcript_prep import (
    run_step0a_chunking,
    run_step0_prep,
    get_episode_chunk_paths,
)
from pipeline.step1_metadata import run_step1_metadata
from pipeline.step2_reviews import run_step2_reviews
from pipeline.step3_transcript import (
    run_step3_transcript,
    generate_transcript_editorial_metadata,
    validate_transcript_editorial_metadata,
    DEFAULT_SECTION_HEADINGS,
)
from pipeline.step4_thumbnails import run_step4_thumbnails
from pipeline.step6b_chapters import run_step6b_chapters
from pipeline.step5_youtube import run_step5_youtube, run_humanize_youtube_description
from pipeline.step6_credits import run_step6_credits, export_clean_scroll_for_resolve
from pipeline.step7_feed_sync import run_step7_feed_sync
from pipeline.validators import (
    validate_youtube_description,
    validate_credit_scroll,
    validate_reviews_data,
)
from pipeline.prompt_builder import (
    build_external_llm_prompt,
    ingest_external_llm_output,
)
from pipeline.glossary_manager import (
    load_glossary_data,
    slugify_glossary_id,
    validate_glossary_entry,
    apply_episode_references_to_glossary,
    upsert_glossary_entry,
    humanize_glossary_definition,
    suggest_new_glossary_terms,
)


def _sync_episode_widget_state(episode_id: str) -> None:
    """
    Flags the episode's bound Streamlit widget keys to be reloaded from fresh disk
    state at the very start of the next script run (before widgets are instantiated).
    Also pops current session_state keys immediately.
    """
    st.session_state["_force_reload_widgets_for"] = episode_id
    keys_to_clear = [
        f"ep_title_{episode_id}",
        f"txt_cr_desc_{episode_id}",
        f"txt_reviews_{episode_id}",
        f"mc_transcript_intro_{episode_id}",
        f"mc_transcript_seo_description_{episode_id}",
        f"head_sec_{episode_id}_0",
        f"head_sec_{episode_id}_1",
        f"head_sec_{episode_id}_2",
        f"txt_chapters_{episode_id}",
        f"txt_yt_desc_{episode_id}",
    ]
    for k in keys_to_clear:
        st.session_state.pop(k, None)


def _apply_pending_widget_sync(episode_id: str, state_data: Optional[Dict[str, Any]] = None) -> None:
    """
    Must be called BEFORE widgets for `episode_id` are rendered.
    If `_force_reload_widgets_for == episode_id` (or if `ep_title_<id>` is blank in
    session_state while `state_data['episode_title']` is non-empty), explicitly writes
    fresh artifact/state values into `st.session_state` so Streamlit widgets reflect
    newly generated data immediately on rerun.
    """
    if state_data is None:
        state_data = load_step_state(episode_id)

    ep_dir = get_episodes_dir(episode_id)
    force = st.session_state.get("_force_reload_widgets_for") == episode_id

    fresh_title = (state_data.get("episode_title") or "").strip()
    title_key = f"ep_title_{episode_id}"
    if force or (fresh_title and not str(st.session_state.get(title_key) or "").strip()):
        st.session_state[title_key] = fresh_title

    if force:
        cr_file = ep_dir / "credits.md"
        if cr_file.exists():
            st.session_state[f"txt_cr_desc_{episode_id}"] = cr_file.read_text(encoding="utf-8")

        rev_file = ep_dir / "reviews.json"
        if rev_file.exists():
            st.session_state[f"txt_reviews_{episode_id}"] = rev_file.read_text(encoding="utf-8")

        tr_file = ep_dir / "transcript.json"
        tr_json: Dict[str, Any] = {}
        if tr_file.exists():
            try:
                tr_json = json.loads(tr_file.read_text(encoding="utf-8"))
            except Exception:
                tr_json = {}

        intro_val = state_data.get("transcript_intro") or tr_json.get("intro") or ""
        seo_val = state_data.get("transcript_seo_description") or tr_json.get("seo_description") or ""
        st.session_state[f"mc_transcript_intro_{episode_id}"] = intro_val
        st.session_state[f"mc_transcript_seo_description_{episode_id}"] = seo_val

        saved_headings = state_data.get("section_headings") or []
        tr_sections = tr_json.get("sections", [])
        for s_i in range(3):
            default_h = (
                (tr_sections[s_i].get("heading") if s_i < len(tr_sections) else None)
                or (saved_headings[s_i] if s_i < len(saved_headings) else None)
                or DEFAULT_SECTION_HEADINGS[s_i]
            )
            st.session_state[f"head_sec_{episode_id}_{s_i}"] = default_h

        chap_file = ep_dir / "chapters.txt"
        if chap_file.exists():
            st.session_state[f"txt_chapters_{episode_id}"] = chap_file.read_text(encoding="utf-8")

        yt_file = ep_dir / "youtube_description.txt"
        if yt_file.exists():
            st.session_state[f"txt_yt_desc_{episode_id}"] = yt_file.read_text(encoding="utf-8")

        st.session_state.pop("_force_reload_widgets_for", None)


def _render_file_pill(path_str: str, label: str, optional_hint: str = "") -> None:
    """Renders a website-themed file existence pill under an intake path input."""
    p = Path(path_str) if path_str else None
    if p and p.exists() and p.is_file():
        size_kb = p.stat().st_size / 1024.0
        st.markdown(
            f'<div class="fgg-file-pill ok">🟢 {html.escape(label)} Found ({size_kb:.1f} KB)</div>',
            unsafe_allow_html=True,
        )
    else:
        hint = f" — {optional_hint}" if optional_hint else ""
        st.markdown(
            f'<div class="fgg-file-pill warn">🟠 {html.escape(label)} Missing{html.escape(hint)}</div>',
            unsafe_allow_html=True,
        )


def _render_external_llm_panel(
    step_name: str,
    episode_id: str,
    podcast_num_val: int,
    guest_val: Optional[str],
    provider: Optional[str] = None,
    model: Optional[str] = None,
    thinking_level: Optional[str] = None,
    steering_notes: Optional[str] = None,
) -> None:
    """
    Renders an attachment-first External LLM Prompt Builder & Paste-Back Validator
    panel for Claude / ChatGPT workflows.
    """
    st.markdown("---")
    st.markdown("##### 📋 External LLM Workflow (Attachment-First Prompt + Paste-Back Validator)")
    st.caption(
        "Use your Claude or ChatGPT subscription without hitting prompt length limits: "
        "download or reveal the 3 episode-named chunk files below, attach them to your chat, "
        "and copy the attachment-first prompt."
    )

    chunk_paths = get_episode_chunk_paths(episode_id)
    existing_chunks = [p for p in chunk_paths if p.exists()]

    if existing_chunks:
        dl_cols = st.columns(4)
        for idx, cp in enumerate(chunk_paths):
            if cp.exists():
                with dl_cols[idx]:
                    st.download_button(
                        f"⬇ {cp.name}",
                        data=cp.read_text(encoding="utf-8"),
                        file_name=cp.name,
                        mime="text/plain",
                        key=f"dl_{step_name}_{episode_id}_c{idx+1}",
                        width="stretch",
                    )
        with dl_cols[3]:
            if st.button("📂 Reveal in Finder", key=f"reveal_{step_name}_{episode_id}", width="stretch"):
                subprocess.run(["open", "-R", str(existing_chunks[0])], check=False)
    else:
        st.info(f"ℹ️ Run **Step 0a (Pre-Edit Chunking)** first to generate `{episode_id}chunk_1..3.txt` for attachment.")

    try:
        prompt_text = build_external_llm_prompt(
            step_name,
            episode_id,
            podcast_episode_number=podcast_num_val,
            guest_name=guest_val,
        )
        with st.expander("📄 View & Copy Attachment-First External LLM Prompt", expanded=False):
            st.code(prompt_text, language="markdown")
    except Exception as e:
        st.warning(f"Could not build external prompt: {e}")

    pasted_val = st.text_area(
        "Paste External LLM Output Here",
        value="",
        height=160,
        placeholder="Paste the response from Claude / ChatGPT here to validate, save to disk, and mark this step Done...",
        key=f"ext_paste_{step_name}_{episode_id}",
    )

    auto_humanize_paste = False
    if step_name == "step5_youtube":
        auto_humanize_paste = st.checkbox(
            "Run /humanizer skill automatically after pasting",
            value=True,
            key=f"chk_ext_humanize_{episode_id}",
        )

    if st.button("📥 Save & Validate Pasted Output", key=f"btn_ext_save_{step_name}_{episode_id}"):
        if not pasted_val.strip():
            st.error("Please paste output from your external LLM before saving.")
        else:
            try:
                spinner_msg = (
                    "Running /humanizer skill and validating..."
                    if (step_name == "step5_youtube" and auto_humanize_paste)
                    else "Validating and saving pasted output..."
                )
                with st.spinner(spinner_msg):
                    res = ingest_external_llm_output(
                        step_name,
                        episode_id,
                        pasted_val,
                        podcast_episode_number=podcast_num_val,
                        guest_name=guest_val,
                        provider=provider,
                        model=model,
                        run_humanizer=auto_humanize_paste if step_name == "step5_youtube" else False,
                        thinking_level=thinking_level,
                        steering_notes=steering_notes,
                    )
                val_res = res.get("validation", {})
                artifact_path = res.get("artifact_path") or next(
                    iter((res.get("artifacts") or {}).values()), ""
                )
                if res.get("humanizer_error"):
                    _sync_episode_widget_state(episode_id)
                    st.warning(
                        f"⚠️ Saved pasted draft to `{artifact_path}`, but the `/humanizer` pass failed: "
                        f"{res['humanizer_error']}. Fix your LLM provider/model or click "
                        "'Run /humanizer Pass on Current Description' above."
                    )
                elif val_res.get("passed"):
                    _sync_episode_widget_state(episode_id)
                    humanized_suffix = " (with `/humanizer` applied)" if res.get("humanized") else ""
                    st.success(f"✅ Validated and saved external output{humanized_suffix} to `{artifact_path}`!")
                    st.rerun()
                else:
                    _sync_episode_widget_state(episode_id)
                    st.error(f"❌ Saved draft, but Quality Gate reported errors: {val_res.get('errors')}")
                    if val_res.get("warnings"):
                        st.warning(f"⚠️ Warnings: {val_res.get('warnings')}")
            except Exception as e:
                st.error(f"❌ Failed to ingest pasted output: {e}")


def render_mission_control():
    st.markdown("## 🚀 Episode Mission Control")
    st.caption("Single-screen production publishing pipeline with persistent state tracking and gated safety approvals.")

    # 1. Top Configuration & Mode Bar
    col_mode1, col_mode2 = st.columns([2, 1])
    with col_mode1:
        st.markdown("**Publishing Safety Gate**")
        st.caption("All pipeline runs execute in Dry-Run mode by default. Switch mode toggle to Live Production to push writes to Supabase.")
        skip_credits_in_run_all = st.checkbox("Skip Credit Scroll in Full Pipeline Run", value=True)
    with col_mode2:
        dry_run_toggle = st.toggle("Mode: Dry Run / Live", value=True, help="Toggle between Dry Run (preview/mock) and Live Production writes. Test episodes are permanently locked to Dry Run.")
        if dry_run_toggle:
            st.info("🟢 **Mode: DRY RUN** (Database writes simulated; test IDs allowed)")
        else:
            st.error("🔴 **Mode: LIVE PRODUCTION** (Live Supabase writes enabled)")

    # 2. Episode Intake Form
    st.markdown("---")
    st.subheader("1. Episode Information & Dual-Transcript Intake")

    col_ep1, col_ep2, col_ep3, col_ep4, col_ep5 = st.columns([1.2, 0.8, 0.8, 1.0, 1.1])
    default_ep_id = st.session_state.get("mc_episode_id", "s02e99")
    episode_id = col_ep1.text_input("Episode ID (e.g. s02e01, s01e99)", value=default_ep_id).strip().lower()
    st.session_state["mc_episode_id"] = episode_id

    # Load persistent state immediately and sync any pending widget reloads BEFORE widgets render
    state_data = load_step_state(episode_id)
    _apply_pending_widget_sync(episode_id, state_data)

    steps_state = state_data.get("steps", {})
    parsed_s, parsed_e = parse_season_episode_from_id(episode_id)
    inferred_riverside, inferred_srt = infer_default_paths(episode_id, parsed_s, parsed_e)

    season_val = col_ep2.number_input("Season", min_value=1, value=state_data.get("season", parsed_s), key=f"season_{episode_id}")
    episode_num_val = col_ep3.number_input("Episode #", min_value=1, value=state_data.get("episode", parsed_e), key=f"ep_num_{episode_id}")
    default_podcast_num = state_data.get("podcast_episode_number") or (7 + episode_num_val if season_val == 2 else episode_num_val)
    podcast_num_val = col_ep4.number_input("Podcast Episode #", min_value=1, value=default_podcast_num, key=f"pod_num_{episode_id}")

    watch_status_options = ["published", "recorded", "watched", "backlog"]
    saved_watch_status = (state_data.get("watch_status") or "published").strip().lower()
    ws_idx = watch_status_options.index(saved_watch_status) if saved_watch_status in watch_status_options else 0
    watch_status_val = col_ep5.selectbox(
        "Watch Status",
        watch_status_options,
        index=ws_idx,
        key=f"watch_status_{episode_id}",
        help="Synced to the Supabase `episodes.watch_status` column during Step 1 and Step 7 (defaults to `published`).",
    )

    col_meta1, col_meta2 = st.columns(2)
    episode_title = col_meta1.text_input(
        "Episode Title (Family Guy)",
        value=state_data.get("episode_title") or "",
        placeholder="Auto-populated from OMDb in Step 1 (or enter manually)",
        key=f"ep_title_{episode_id}",
    )
    # Prevent blank widget value from wiping out an existing title from metadata.json
    effective_episode_title = episode_title.strip() or (state_data.get("episode_title") or "").strip()

    raw_guest_name = col_meta2.text_input("Guest Name (leave blank if none)", value=state_data.get("guest_name") or "", key=f"guest_{episode_id}")
    guest_val = raw_guest_name.strip() if raw_guest_name and raw_guest_name.strip() else None

    col_urls1, col_urls2 = st.columns(2)
    canonical_podcast_url = col_urls1.text_input(
        "Canonical RSS.com Episode Page URL",
        value=state_data.get("canonical_podcast_url", ""),
        placeholder="https://rss.com/podcasts/family-guy-guys/3215265/",
        help=(
            "Paste the public RSS.com episode page URL with its numeric RSS.com ID. "
            "Do not paste the .mp3 enclosure URL and do not use the internal episode ID."
        ),
        key=f"rss_url_{episode_id}",
    ).strip()

    youtube_url_val = col_urls2.text_input(
        "YouTube Video URL (optional)",
        value=state_data.get("youtube_url", ""),
        placeholder="https://www.youtube.com/watch?v=...",
        help="If provided, Step 1 and Step 7 will sync `youtube_url` to the `episodes` table in Supabase.",
        key=f"yt_url_{episode_id}",
    ).strip()

    col_files1, col_files2 = st.columns(2)
    default_riverside = state_data.get("riverside_transcript_path") or inferred_riverside
    default_srt = state_data.get("srt_path") or inferred_srt

    with col_files1:
        riverside_path = st.text_input("Riverside Raw Transcript Path", value=default_riverside, key=f"riv_path_{episode_id}")
        _render_file_pill(riverside_path, "Riverside Raw TXT", "required for Step 0a Chunking")
    with col_files2:
        srt_path = st.text_input("Final-Edit SRT File Path", value=default_srt, key=f"srt_path_{episode_id}")
        _render_file_pill(srt_path, "Final-Edit SRT", "optional until Step 0b / Step 6b")

    # LLM Inference Engine Selection
    st.markdown("##### 🧠 LLM Inference Engine")
    col_llm_prov, col_llm_mod, col_llm_think, col_llm_stat = st.columns([1.0, 1.5, 0.9, 1.3])

    provider_options = ["gemini", "omlx", "openai", "anthropic"]
    saved_prov = state_data.get("llm_provider") or getattr(config, "LLM_PROVIDER", "gemini")
    prov_idx = provider_options.index(saved_prov) if saved_prov in provider_options else 0
    selected_provider = col_llm_prov.selectbox("Provider", provider_options, index=prov_idx, key="mc_llm_prov")

    @st.cache_data(ttl=300, show_spinner=False)
    def _get_cached_available_models(provider: str) -> list[str]:
        return get_available_models(provider)

    available_models = _get_cached_available_models(selected_provider)
    model_options = available_models + ["Custom..."]
    saved_mod = state_data.get("llm_model") or getattr(config, "DEFAULT_PROVIDER_MODELS", {}).get(selected_provider, "")

    mod_idx = 0
    if saved_mod in available_models:
        mod_idx = available_models.index(saved_mod)
    elif saved_mod:
        mod_idx = len(available_models)  # "Custom..."

    selected_model_choice = col_llm_mod.selectbox("Model", model_options, index=mod_idx, key="mc_llm_model")
    if selected_model_choice == "Custom...":
        active_model = col_llm_mod.text_input("Custom Model Name", value=saved_mod if saved_mod not in available_models else "", key="mc_custom_model").strip()
    else:
        active_model = selected_model_choice

    clean_active_model = re.sub(r"\s*\(server offline — typical local models\)", "", active_model).strip()

    thinking_options = getattr(config, "LLM_THINKING_LEVELS", ["high", "medium", "low", "minimal", "default"])
    saved_thinking = (state_data.get("llm_thinking_level") or getattr(config, "LLM_THINKING_LEVEL", "high")).lower()
    think_idx = thinking_options.index(saved_thinking) if saved_thinking in thinking_options else 0
    active_thinking_level = col_llm_think.selectbox(
        "Thinking Effort",
        thinking_options,
        index=think_idx,
        key="mc_llm_thinking",
        disabled=(selected_provider != "gemini"),
        help="Gemini reasoning effort for writing & /humanizer passes ('high' matches Antigravity High).",
    )

    with col_llm_stat:
        st.markdown("<div style='height: 28px;'></div>", unsafe_allow_html=True)
        if selected_provider == "omlx":
            is_offline = any("(server offline" in m for m in available_models)
            if not is_offline:
                st.success("🟢 oMLX Online (localhost:8000)")
            else:
                st.warning("⚠️ oMLX Offline (http://localhost:8000/v1)")
                st.caption("Generation will fail until oMLX server is started.")
        elif selected_provider == "gemini":
            if config.GEMINI_API_KEY:
                st.success("🟢 Gemini API Key Set")
            else:
                st.error("🔴 Missing GEMINI_API_KEY")
        elif selected_provider == "openai":
            if config.OPENAI_API_KEY:
                st.success("🟢 OpenAI API Key Set")
            else:
                st.error("🔴 Missing OPENAI_API_KEY")
        elif selected_provider == "anthropic":
            if config.ANTHROPIC_API_KEY:
                st.success("🟢 Anthropic API Key Set")
            else:
                st.error("🔴 Missing ANTHROPIC_API_KEY")

    # Save inputs to state
    state_data["season"] = season_val
    state_data["episode"] = episode_num_val
    state_data["podcast_episode_number"] = podcast_num_val
    state_data["episode_title"] = effective_episode_title
    state_data["watch_status"] = watch_status_val
    state_data["guest_name"] = guest_val or ""
    state_data["canonical_podcast_url"] = canonical_podcast_url
    state_data["youtube_url"] = youtube_url_val
    state_data["riverside_transcript_path"] = riverside_path
    state_data["srt_path"] = srt_path
    state_data["llm_provider"] = selected_provider
    state_data["llm_model"] = clean_active_model
    state_data["llm_thinking_level"] = active_thinking_level
    save_step_state(episode_id, state_data)

    # Safety check on test IDs
    is_test_id = is_test_episode_id(episode_id)
    if is_test_id:
        st.warning(f"🛡️ Episode ID '{episode_id}' is recognized as a TEST FIXTURE. Production database writes are permanently locked to Dry-Run.")

    # 3. Pipeline Checklist Overview Bar
    st.markdown("---")
    st.subheader("2. Pipeline Status Checklist")

    step_keys = [
        ("0a: Chunk", "step0a_chunking"),
        ("0b: Align", "step0_transcript_prep"),
        ("1: Meta", "step1_metadata"),
        ("6: Credits", "step6_credits"),
        ("2: Reviews", "step2_reviews"),
        ("3: Transcript", "step3_transcript_publish"),
        ("4: Thumbnail", "step4_thumbnails"),
        ("6b: Chapters", "step6b_chapters"),
        ("5: YouTube", "step5_youtube"),
        ("7: Feed Sync", "step7_feed_sync"),
    ]

    cols = st.columns(len(step_keys))
    status_badges = {
        "done": "✅ Done",
        "running": "⏳ Running",
        "error": "❌ Error",
        "pending": "⏸️ Pending",
    }
    for idx, (label, key) in enumerate(step_keys):
        st_info = steps_state.get(key, {})
        status = st_info.get("status", "pending")
        status_cls = status if status in status_badges else "pending"
        badge_txt = status_badges.get(status_cls, "⏸️ Pending")
        with cols[idx]:
            st.markdown(
                f"""
                <div class="fgg-step-card {status_cls}">
                    <div class="fgg-step-label">{html.escape(label)}</div>
                    <div class="fgg-step-status">{badge_txt}</div>
                </div>
                """,
                unsafe_allow_html=True,
            )

    st.markdown("<div style='height: 12px;'></div>", unsafe_allow_html=True)
    ep_dir = get_episodes_dir(episode_id)

    # Run Pre-Edit, Run Full, Refresh, and Reset Controls
    col_btn_pre, col_btn_full, col_btn_ref, col_btn_rst = st.columns([1.6, 1.8, 0.8, 0.8])

    if col_btn_pre.button("▶ Run Pre-Edit (0a -> 1 -> 6 -> 2)", width="stretch", help="Runs raw transcript chunking, OMDb metadata, credit scroll, and host reviews without requiring a Final-Edit SRT."):
        with st.spinner("Executing Pre-Edit pipeline (0a -> 1 -> 6 -> 2)..."):
            effective_dry_run = True if is_test_id else dry_run_toggle
            confirm_str = "PUBLISH TO PRODUCTION" if not effective_dry_run else ""
            try:
                st.toast("Running Step 0a: Pre-Edit Chunking...")
                run_step0a_chunking(episode_id, riverside_path, dry_run=effective_dry_run)
                st.toast("Running Step 1: OMDb Metadata...")
                run_step1_metadata(
                    episode_id,
                    season_val,
                    episode_num_val,
                    dry_run=effective_dry_run,
                    confirm_phrase=confirm_str,
                    watch_status=watch_status_val,
                    youtube_url=youtube_url_val,
                )
                if not skip_credits_in_run_all:
                    st.toast("Running Step 6: Credit Scroll...")
                    run_step6_credits(
                        episode_id,
                        podcast_episode_number=podcast_num_val,
                        guest_name=guest_val,
                        dry_run=effective_dry_run,
                        provider=selected_provider,
                        model=clean_active_model,
                        thinking_level=active_thinking_level,
                        steering_notes=state_data.get("credits_steering_notes", ""),
                    )
                st.toast("Running Step 2: Host Reviews...")
                run_step2_reviews(
                    episode_id,
                    guest_name=guest_val,
                    dry_run=effective_dry_run,
                    confirm_phrase=confirm_str,
                    provider=selected_provider,
                    model=clean_active_model,
                    thinking_level=active_thinking_level,
                )
                _sync_episode_widget_state(episode_id)
                st.success("🎉 Pre-Edit pipeline (0a -> 1 -> 6 -> 2) completed!")
                st.rerun()
            except Exception as e:
                st.error(f"❌ Pre-Edit pipeline halted on error: {e}")

    if col_btn_full.button("▶ Run Full Pipeline (0a -> 0b -> 1 -> 2 -> 3 -> 4 -> 6b -> 5 -> 6 -> 7)", width="stretch", type="primary"):
        with st.spinner("Executing full pipeline in order..."):
            effective_dry_run = True if is_test_id else dry_run_toggle
            confirm_str = "PUBLISH TO PRODUCTION" if not effective_dry_run else ""
            try:
                # Step 0a & 0b
                active_known_cuts = st.session_state.get(f"txt_known_cuts_{episode_id}", state_data.get("known_cuts"))
                run_step0a_chunking(episode_id, riverside_path, dry_run=effective_dry_run)
                run_step0_prep(episode_id, riverside_path, srt_path, dry_run=effective_dry_run, known_cuts=active_known_cuts)
                # Step 1
                st.toast("Running Step 1: Metadata...")
                s1_res = run_step1_metadata(
                    episode_id,
                    season_val,
                    episode_num_val,
                    dry_run=effective_dry_run,
                    confirm_phrase=confirm_str,
                    watch_status=watch_status_val,
                    youtube_url=youtube_url_val,
                )
                active_title = (s1_res.get("metadata") or {}).get("title") or effective_episode_title
                # Step 2
                st.toast("Running Step 2: Reviews...")
                run_step2_reviews(
                    episode_id,
                    guest_name=guest_val,
                    dry_run=effective_dry_run,
                    confirm_phrase=confirm_str,
                    provider=selected_provider,
                    model=clean_active_model,
                    thinking_level=active_thinking_level,
                )
                # Step 3
                st.toast("Running Step 3: Transcript & Editorial Metadata...")
                cur_intro = state_data.get("transcript_intro", "")
                cur_seo = state_data.get("transcript_seo_description", "")
                cur_headings = state_data.get("section_headings") or list(DEFAULT_SECTION_HEADINGS)
                run_step3_transcript(
                    episode_id,
                    publish=not effective_dry_run,
                    dry_run=effective_dry_run,
                    section_headings=cur_headings,
                    intro=cur_intro,
                    seo_description=cur_seo,
                    auto_generate_editorial=True,
                    provider=selected_provider,
                    model=clean_active_model,
                    thinking_level=active_thinking_level,
                )
                # Step 4
                st.toast("Running Step 4: Thumbnails...")
                run_step4_thumbnails(
                    episode_id,
                    episode_title=active_title,
                    season=season_val,
                    dry_run=effective_dry_run,
                    fandom_page_override=state_data.get("fandom_page_override"),
                )
                # Step 6b
                st.toast("Running Step 6b: Chapters...")
                run_step6b_chapters(episode_id, dry_run=effective_dry_run, provider=selected_provider, model=clean_active_model)
                # Step 5
                st.toast("Running Step 5: YouTube Description + /humanizer...")
                run_step5_youtube(
                    episode_id,
                    guest_name=guest_val,
                    dry_run=effective_dry_run,
                    provider=selected_provider,
                    model=clean_active_model,
                    thinking_level=active_thinking_level,
                    steering_notes=state_data.get("youtube_steering_notes", ""),
                )
                # Step 6
                if not skip_credits_in_run_all:
                    st.toast("Running Step 6: Fake Credits...")
                    run_step6_credits(
                        episode_id,
                        podcast_episode_number=podcast_num_val,
                        guest_name=guest_val,
                        dry_run=effective_dry_run,
                        provider=selected_provider,
                        model=clean_active_model,
                        thinking_level=active_thinking_level,
                        steering_notes=state_data.get("credits_steering_notes", ""),
                    )
                else:
                    st.toast("Skipping Step 6: Fake Credits (toggle enabled)")
                # Step 7
                st.toast("Running Step 7: Feed Sync...")
                run_step7_feed_sync(
                    episode_id,
                    season=season_val,
                    episode_number=episode_num_val,
                    canonical_podcast_url=canonical_podcast_url,
                    watch_status=watch_status_val,
                    youtube_url=youtube_url_val,
                    dry_run=effective_dry_run,
                )
                _sync_episode_widget_state(episode_id)
                st.success("🎉 All pipeline steps executed successfully!")
                st.rerun()
            except Exception as e:
                st.error(f"❌ Pipeline halted on error: {e}")
                for s_name in ["step2_reviews", "step5_youtube", "step6_credits"]:
                    raw_path = ep_dir / f"llm_raw_{s_name}.txt"
                    if raw_path.exists():
                        try:
                            with open(raw_path, "r", encoding="utf-8") as rf:
                                r_txt = rf.read()
                            if r_txt.strip():
                                st.error(f"⚠️ Raw LLM Response for {s_name}:")
                                st.code(r_txt, language="text")
                        except Exception:
                            pass

    if col_btn_ref.button("⟳ Refresh", width="stretch"):
        _sync_episode_widget_state(episode_id)
        st.rerun()

    if col_btn_rst.button("🗑 Reset State", width="stretch"):
        from pipeline.state import reset_step_state
        reset_step_state(episode_id)
        _sync_episode_widget_state(episode_id)
        st.success(f"State reset for {episode_id}")
        st.rerun()

    # 4. Detailed Step-by-Step Accordion Cards
    st.markdown("---")
    st.subheader("3. Per-Step Artifacts, Quality Gates & Actions")

    # --- STEP 0a ---
    with st.expander("Step 0a: Pre-Edit Raw Transcript Chunking & Glossary Spotter (No SRT Required)", expanded=False):
        s0a_info = steps_state.get("step0a_chunking", {})
        st.write(f"**Status:** `{s0a_info.get('status', 'pending')}` | **Updated:** `{s0a_info.get('updated_at')}`")
        st.caption(
            f"Cleans the raw Riverside `.txt` transcript and splits it into `{episode_id}chunk_1.txt`, "
            f"`{episode_id}chunk_2.txt`, and `{episode_id}chunk_3.txt` before you finish the video edit. "
            "Does not require an `.srt` file and never touches `alignment.json`."
        )
        if s0a_info.get("logs"):
            st.code(s0a_info["logs"], language="text")

        if st.button("✂️ Run Step 0a (Clean & Chunk Raw Riverside Transcript)", key="btn_s0a"):
            try:
                run_step0a_chunking(episode_id, riverside_path, dry_run=dry_run_toggle)
                _sync_episode_widget_state(episode_id)
                st.success(f"Generated `{episode_id}chunk_1..3.txt` and scanned glossary terms!")
                st.rerun()
            except Exception as e:
                st.error(f"❌ Step 0a Failed: {e}")

        ep_chunk_paths = get_episode_chunk_paths(episode_id)
        full_clean_path = ep_dir / "chunks" / f"{episode_id}full_cleaned_transcript.txt"
        if any(p.exists() for p in ep_chunk_paths):
            st.markdown("##### 📦 Episode-Named Transcript Chunks")
            c_dl1, c_dl2, c_dl3, c_dl4, c_dl5 = st.columns(5)
            for idx, cp in enumerate(ep_chunk_paths):
                if cp.exists():
                    with [c_dl1, c_dl2, c_dl3][idx]:
                        st.download_button(
                            f"⬇ {cp.name}",
                            data=cp.read_text(encoding="utf-8"),
                            file_name=cp.name,
                            mime="text/plain",
                            key=f"s0a_dl_c{idx+1}_{episode_id}",
                            width="stretch",
                        )
            if full_clean_path.exists():
                with c_dl4:
                    st.download_button(
                        f"⬇ {full_clean_path.name}",
                        data=full_clean_path.read_text(encoding="utf-8"),
                        file_name=full_clean_path.name,
                        mime="text/plain",
                        key=f"s0a_dl_full_{episode_id}",
                        width="stretch",
                    )
            with c_dl5:
                if st.button("📂 Reveal Chunks in Finder", key=f"s0a_finder_{episode_id}", width="stretch"):
                    target_reveal = next((p for p in ep_chunk_paths if p.exists()), ep_dir)
                    subprocess.run(["open", "-R", str(target_reveal)], check=False)

        # Glossary Spotter Display
        glossary_hits_file = ep_dir / "glossary_hits.json"
        glossary_hits = []
        if glossary_hits_file.exists():
            try:
                glossary_hits = json.loads(glossary_hits_file.read_text(encoding="utf-8"))
            except Exception:
                glossary_hits = []

        if glossary_hits:
            st.markdown(f"##### 📖 Official Glossary Terms Spotted ({len(glossary_hits)})")
            for hit in glossary_hits:
                tag_badge = "✅ In glossary-data.json" if hit.get("already_referenced_for_episode") else "🆕 New Episode Appearance!"
                st.markdown(
                    f"- **{hit.get('term')}** ({hit.get('category', 'Bit')}) — `{hit.get('count')}x` "
                    f"(First at `{hit.get('first_timestamp')}` by **{hit.get('first_speaker')}**) • {tag_badge}"
                )

    # --- STEP 0c: Glossary Sync & New-Term Editor ---
    with st.expander("Step 0c: Glossary Sync & New-Term Editor (glossary-data.json)", expanded=False):
        st.caption(
            "Option A (static single source of truth): updates `glossary-data.json` locally, "
            "which is imported directly by `/glossary`. Commit and run `npm run deploy` when ready to publish live."
        )

        # Apply any pending editor population BEFORE widgets instantiate
        pending_editor = st.session_state.pop(f"_pending_glossary_editor_{episode_id}", None)
        if isinstance(pending_editor, dict):
            for field_key, field_val in pending_editor.items():
                st.session_state[f"gl_ed_{field_key}_{episode_id}"] = field_val

        try:
            glossary_doc = load_glossary_data()
            glossary_categories = [
                c.get("name") for c in glossary_doc.get("categories") or [] if c.get("name")
            ]
            existing_glossary_ids = {
                e.get("id") for e in glossary_doc.get("entries") or [] if e.get("id")
            }
        except Exception as gl_err:
            glossary_doc = {"categories": [], "entries": []}
            glossary_categories = [
                "Critical & Comedic Frameworks",
                "Recurring Segments & Review Metrics",
                "Host Personas, Inside Jokes & Production Slang",
                "Advanced Comedic Terminology",
                "Host Aliases & Meta-Lore",
            ]
            existing_glossary_ids = set()
            st.error(f"Could not load glossary-data.json: {gl_err}")

        st.markdown("##### A. Sync Spotted Episode Appearances")
        glossary_hits_file = ep_dir / "glossary_hits.json"
        glossary_hits = []
        if glossary_hits_file.exists():
            try:
                glossary_hits = json.loads(glossary_hits_file.read_text(encoding="utf-8"))
            except Exception:
                glossary_hits = []

        if not glossary_hits:
            st.info("No `glossary_hits.json` found yet. Run **Step 0a** above to scan the transcript.")
        else:
            sync_selections = []
            for hit in glossary_hits:
                hid = hit.get("id", "")
                already_ref = bool(hit.get("already_referenced_for_episode"))
                status_lbl = "✅ Already in glossary" if already_ref else "🆕 New appearance"
                c_chk, c_note, c_ts = st.columns([2.2, 1.4, 0.8])
                with c_chk:
                    checked = st.checkbox(
                        f"**{hit.get('term')}** ({hit.get('count', 0)}x) — {status_lbl}",
                        value=not already_ref,
                        key=f"gl_sync_chk_{episode_id}_{hid}",
                    )
                    st.caption(
                        f"First at `{hit.get('first_timestamp')}` by **{hit.get('first_speaker')}**: "
                        f"\"{hit.get('snippet', '')}\""
                    )
                with c_note:
                    ref_note = st.text_input(
                        "Optional note",
                        value="",
                        placeholder="e.g. discussed in recap",
                        key=f"gl_sync_note_{episode_id}_{hid}",
                    ).strip()
                with c_ts:
                    include_ts = st.checkbox(
                        "Include timestamp",
                        value=False,
                        key=f"gl_sync_ts_{episode_id}_{hid}",
                    )

                if checked:
                    sync_selections.append({
                        "id": hid,
                        "timestamp": hit.get("first_timestamp") if include_ts else "",
                        "note": ref_note,
                    })

            col_gl_dry, col_gl_save = st.columns(2)
            if col_gl_dry.button("👁 Preview Sync (Dry Run)", key=f"btn_gl_sync_dry_{episode_id}", width="stretch"):
                try:
                    res = apply_episode_references_to_glossary(
                        episode_id, sync_selections, dry_run=True
                    )
                    st.info(
                        f"Dry Run Preview — Would add: {res['added'] or 'none'} | "
                        f"Would update: {res['updated'] or 'none'} | "
                        f"Skipped: {res['skipped'] or 'none'}"
                    )
                except Exception as e:
                    st.error(f"❌ Dry Run failed: {e}")

            if col_gl_save.button(
                "💾 Save Selected References to glossary-data.json",
                key=f"btn_gl_sync_save_{episode_id}",
                type="primary",
                width="stretch",
            ):
                if is_test_id:
                    st.error("BLOCKED: Test episode IDs cannot modify glossary-data.json.")
                elif not sync_selections:
                    st.warning("Select at least one term to sync.")
                else:
                    try:
                        res = apply_episode_references_to_glossary(
                            episode_id, sync_selections, dry_run=False
                        )
                        st.success(
                            f"✅ Updated `glossary-data.json` — Added: {len(res['added'])}, "
                            f"Updated: {len(res['updated'])}, Skipped: {len(res['skipped'])}. "
                            "Commit and run `npm run deploy` when ready to publish live."
                        )
                        st.rerun()
                    except Exception as e:
                        st.error(f"❌ Failed to save glossary references: {e}")

        st.markdown("---")
        st.markdown("##### B. Spot New Bits (LLM) & Add / Humanize Glossary Entry")

        gl_steering = st.text_input(
            "Glossary Discovery / Humanizer Steering Notes (optional)",
            value="",
            placeholder="e.g. Look for any new rating unit or recurring joke about Meg...",
            key=f"gl_steering_{episode_id}",
        ).strip()
        gl_auto_hum = st.checkbox(
            "Auto-run /humanizer on suggested definitions",
            value=True,
            key=f"gl_auto_hum_{episode_id}",
        )

        if st.button("✨ Scan Transcript for New Glossary Bits (LLM)", key=f"btn_gl_suggest_{episode_id}"):
            try:
                with st.spinner("Scanning episode chunks for new glossary candidates..."):
                    sug_res = suggest_new_glossary_terms(
                        episode_id,
                        provider=selected_provider,
                        model=clean_active_model,
                        thinking_level=active_thinking_level,
                        run_humanizer=gl_auto_hum,
                        steering_notes=gl_steering,
                    )
                st.success(
                    f"Found {len(sug_res['suggestions'])} candidate(s) and saved to `{sug_res['artifact_path']}`."
                )
                st.rerun()
            except Exception as e:
                st.error(f"❌ Glossary discovery failed: {e}")

        sug_file = ep_dir / "glossary_suggestions.json"
        if sug_file.exists():
            try:
                sug_doc = json.loads(sug_file.read_text(encoding="utf-8"))
                candidates = sug_doc.get("candidates") or []
            except Exception:
                candidates = []

            if candidates:
                st.markdown(f"**Suggested New Candidates ({len(candidates)}):**")
                for c_idx, cand in enumerate(candidates):
                    with st.container(border=True):
                        st.markdown(f"**{cand.get('term')}** (`{cand.get('id')}`) — *{cand.get('category')}*")
                        if cand.get("aka"):
                            st.caption(f"AKA: {cand.get('aka')}")
                        st.write(cand.get("definition", ""))
                        if cand.get("evidence_quote"):
                            st.caption(f"Transcript evidence: \"{cand.get('evidence_quote')}\"")
                        if cand.get("humanized") and cand.get("draft_definition") != cand.get("definition"):
                            with st.expander("🔍 Compare Pre-Humanizer Draft vs. Humanized", expanded=False):
                                st.caption("Before `/humanizer`:")
                                st.code(cand.get("draft_definition", ""), language="text")
                                if cand.get("survived_tells"):
                                    st.caption("Tells caught:")
                                    st.markdown(cand.get("survived_tells", ""))
                        if st.button("📥 Load into Editor", key=f"btn_gl_load_{episode_id}_{c_idx}"):
                            st.session_state[f"_pending_glossary_editor_{episode_id}"] = {
                                "term": cand.get("term", ""),
                                "id": cand.get("id", ""),
                                "aka": cand.get("aka", ""),
                                "category": cand.get("category", glossary_categories[0]),
                                "definition": cand.get("definition", ""),
                                "timestamp": cand.get("timestamp", ""),
                                "note": cand.get("note", ""),
                                "set_origin": True,
                            }
                            st.session_state.pop(f"_gl_hum_audit_{episode_id}", None)
                            st.rerun()

        st.markdown("**Add / Humanize New Glossary Entry**")
        c_ed1, c_ed2, c_ed3 = st.columns([1.4, 1.1, 1.3])
        ed_term = c_ed1.text_input("Term", value="", key=f"gl_ed_term_{episode_id}").strip()
        suggested_id = slugify_glossary_id(ed_term) if ed_term else ""
        ed_id = c_ed2.text_input(
            "Slug ID",
            value=suggested_id,
            placeholder="auto-generated-from-term",
            key=f"gl_ed_id_{episode_id}",
        ).strip()
        ed_cat = c_ed3.selectbox(
            "Category",
            glossary_categories,
            key=f"gl_ed_category_{episode_id}",
        )

        c_ed4, c_ed5, c_ed6 = st.columns([1.2, 0.9, 1.3])
        ed_aka = c_ed4.text_input("AKA (optional)", value="", key=f"gl_ed_aka_{episode_id}").strip()
        ed_ts = c_ed5.text_input(
            "Timestamp (optional)",
            value="",
            placeholder="e.g. 1:14:22",
            key=f"gl_ed_timestamp_{episode_id}",
        ).strip()
        ed_note = c_ed6.text_input(
            "Reference Note (optional)",
            value="",
            placeholder="e.g. coined during recap",
            key=f"gl_ed_note_{episode_id}",
        ).strip()

        ed_set_origin = st.checkbox(
            f"Set First Appearance (origin) and initial reference to S{season_val}E{episode_num_val}",
            value=True,
            key=f"gl_ed_set_origin_{episode_id}",
        )
        ed_def = st.text_area(
            "Definition",
            value="",
            height=130,
            key=f"gl_ed_definition_{episode_id}",
        )

        eff_id = ed_id or suggested_id
        draft_ref_obj = {"season": int(season_val), "episode": int(episode_num_val)}
        if ed_ts:
            draft_ref_obj["timestamp"] = ed_ts
        if ed_note:
            draft_ref_obj["note"] = ed_note

        candidate_entry = {
            "id": eff_id,
            "term": ed_term,
            "category": ed_cat,
            "definition": ed_def,
            "origin": dict(draft_ref_obj) if ed_set_origin else None,
            "references": [dict(draft_ref_obj)] if ed_set_origin else [],
        }
        if ed_aka:
            candidate_entry["aka"] = ed_aka

        if ed_term or ed_def:
            v_gl = validate_glossary_entry(
                candidate_entry,
                existing_ids=existing_glossary_ids,
                valid_categories=set(glossary_categories),
                allow_update=False,
            )
            if v_gl["passed"]:
                st.success("✅ Glossary Quality Gate: Valid schema, unique slug, zero em/en/double-hyphen dashes, straight quotes only.")
            else:
                st.error(f"❌ Validation Errors: {'; '.join(v_gl['errors'])}")

        hum_audit = st.session_state.get(f"_gl_hum_audit_{episode_id}")
        if isinstance(hum_audit, dict) and hum_audit.get("definition"):
            with st.expander("🔍 Last /humanizer Audit (Definition)", expanded=False):
                st.caption("Before `/humanizer`:")
                st.code(hum_audit.get("draft", ""), language="text")
                st.caption("After `/humanizer`:")
                st.code(hum_audit.get("definition", ""), language="text")
                if hum_audit.get("survived_tells"):
                    st.caption("Tells caught and fixed:")
                    st.markdown(hum_audit["survived_tells"])

        col_ed_hum, col_ed_save = st.columns(2)
        if col_ed_hum.button("✍️ Run /humanizer Pass on Definition", key=f"btn_gl_hum_{episode_id}", width="stretch"):
            if not ed_def.strip():
                st.error("Enter a draft definition before running /humanizer.")
            else:
                try:
                    with st.spinner("Running /humanizer pass on glossary definition..."):
                        h_res = humanize_glossary_definition(
                            term=ed_term,
                            draft_definition=ed_def,
                            category=ed_cat,
                            aka=ed_aka,
                            provider=selected_provider,
                            model=clean_active_model,
                            thinking_level=active_thinking_level,
                            steering_notes=gl_steering,
                        )
                    st.session_state[f"_gl_hum_audit_{episode_id}"] = h_res
                    st.session_state[f"_pending_glossary_editor_{episode_id}"] = {
                        "definition": h_res["definition"],
                    }
                    st.rerun()
                except Exception as e:
                    st.error(f"❌ /humanizer pass failed: {e}")

        if col_ed_save.button(
            "➕ Save Entry to glossary-data.json",
            key=f"btn_gl_add_{episode_id}",
            type="primary",
            width="stretch",
        ):
            if is_test_id:
                st.error("BLOCKED: Test episode IDs cannot modify glossary-data.json.")
            else:
                try:
                    saved = upsert_glossary_entry(
                        candidate_entry,
                        episode_id=episode_id,
                        allow_update=False,
                        dry_run=False,
                    )
                    st.success(
                        f"✅ Added `{saved['entry']['term']}` (`{saved['entry']['id']}`) to `glossary-data.json`. "
                        "Commit and run `npm run deploy` when ready to publish live."
                    )
                    st.rerun()
                except Exception as e:
                    st.error(f"❌ Failed to save glossary entry: {e}")

    # --- STEP 0b ---
    with st.expander("Step 0b: Final-Edit SRT Alignment", expanded=False):
        s0_info = steps_state.get("step0_transcript_prep", {})
        st.write(f"**Status:** `{s0_info.get('status', 'pending')}` | **Updated:** `{s0_info.get('updated_at')}`")
        if s0_info.get("logs"):
            st.code(s0_info["logs"], language="text")

        known_cuts = st.text_input(
            "Known Cuts (optional, e.g. '43:32, 7m10s' or '43:32, 430s')",
            value=state_data.get("known_cuts", ""),
            key=f"txt_known_cuts_{episode_id}"
        )
        if known_cuts != state_data.get("known_cuts", ""):
            state_data["known_cuts"] = known_cuts
            save_step_state(episode_id, state_data)

        alignment_file = ep_dir / "alignment.json"
        if alignment_file.exists():
            with open(alignment_file) as f:
                align_doc = json.load(f)
            sum_data = align_doc.get("summary", {})
            st.metric("Substantive Match Rate", f"{sum_data.get('match_percentage', 0)}%", f"{sum_data.get('matched_segments', 0)} matched / {sum_data.get('unmatched_segments', 0)} unmatched")

        if st.button("Re-run Step 0b (Final-Edit SRT Alignment)", key="btn_s0"):
            state_data["known_cuts"] = known_cuts
            save_step_state(episode_id, state_data)
            run_step0_prep(episode_id, riverside_path, srt_path, dry_run=dry_run_toggle, known_cuts=known_cuts)
            st.rerun()

    # --- STEP 1 ---
    with st.expander("Step 1: Episode Metadata (OMDb)", expanded=False):
        s1_info = steps_state.get("step1_metadata", {})
        st.write(f"**Status:** `{s1_info.get('status', 'pending')}` | **Updated:** `{s1_info.get('updated_at')}`")
        if s1_info.get("logs"):
            st.code(s1_info["logs"], language="text")

        meta_file = ep_dir / "metadata.json"
        if meta_file.exists():
            with open(meta_file) as f:
                meta_json = json.load(f)
            st.json(meta_json)

        c_s1_1, c_s1_2 = st.columns(2)
        if c_s1_1.button("Fetch / Refresh Metadata (OMDb)", key="btn_s1"):
            run_step1_metadata(
                episode_id,
                season_val,
                episode_num_val,
                dry_run=True,
                watch_status=watch_status_val,
                youtube_url=youtube_url_val,
                use_existing_artifact=False,
            )
            _sync_episode_widget_state(episode_id)
            st.rerun()

        with c_s1_2:
            if not dry_run_toggle:
                if st.button("Push to Supabase (LIVE)", type="primary", key="btn_write_s1"):
                    if is_test_id:
                        st.error("BLOCKED: Test episode IDs cannot write to live database.")
                    else:
                        run_step1_metadata(
                            episode_id,
                            season_val,
                            episode_num_val,
                            dry_run=False,
                            confirm_phrase="PUBLISH TO PRODUCTION",
                            watch_status=watch_status_val,
                            youtube_url=youtube_url_val,
                            use_existing_artifact=True,
                        )
                        _sync_episode_widget_state(episode_id)
                        st.success(f"Metadata pushed to Supabase (watch_status='{watch_status_val}')!")
                        st.rerun()
            else:
                if st.button("Simulate Push (Dry Run)", key="btn_write_s1"):
                    run_step1_metadata(
                        episode_id,
                        season_val,
                        episode_num_val,
                        dry_run=True,
                        watch_status=watch_status_val,
                        youtube_url=youtube_url_val,
                        use_existing_artifact=True,
                    )
                    _sync_episode_widget_state(episode_id)
                    st.info("Simulated metadata push to Supabase (Dry Run complete).")
                    st.rerun()

    # --- STEP 6 ---
    with st.expander("Step 6: Fake Credit Scroll", expanded=False):
        s6_info = steps_state.get("step6_credits", {})
        st.write(f"**Status:** `{s6_info.get('status', 'pending')}` | **Updated:** `{s6_info.get('updated_at')}`")
        prov_s6 = s6_info.get("llm_provenance")
        if prov_s6:
            st.caption(f"🧠 **Model Provenance:** Generated with `{prov_s6.get('provider')}` / `{prov_s6.get('model')}` at {prov_s6.get('generated_at')}")

        if s6_info.get("logs"):
            st.code(s6_info["logs"], language="text")

        raw_err_file_s6 = ep_dir / "llm_raw_step6_credits.txt"
        if raw_err_file_s6.exists():
            with open(raw_err_file_s6, "r", encoding="utf-8") as f:
                raw_err_text_s6 = f.read()
            if raw_err_text_s6.strip():
                st.error("⚠️ Raw LLM Response (Generation/Formatting Failed):")
                st.code(raw_err_text_s6, language="text")

        cr_file = ep_dir / "credits.md"
        cr_content = ""
        if cr_file.exists():
            with open(cr_file, "r", encoding="utf-8") as f:
                cr_content = f.read()
            new_cr = st.text_area("Credits Markdown (editable)", value=cr_content, height=280, key=f"txt_cr_desc_{episode_id}")
            if new_cr != cr_content:
                with open(cr_file, "w", encoding="utf-8") as f:
                    f.write(new_cr)
                cr_content = new_cr

            # Run validator live on text area content
            v_cr = validate_credit_scroll(cr_content, podcast_episode_number=podcast_num_val)
            if v_cr["passed"] and not v_cr["warnings"]:
                st.success("✅ Quality Gate: Countdown verified, disclaimers present, tier item counts in range (numeric digits supported).")
            else:
                if v_cr["errors"]:
                    st.error(f"❌ Quality Gate Errors: {v_cr['errors']}")
                if v_cr["warnings"]:
                    st.warning(f"⚠️ Quality Gate Warnings: {v_cr['warnings']}")

            col_cr_act1, col_cr_act2 = st.columns(2)
            with col_cr_act1:
                if st.button("🎬 Export Clean Scroll for DaVinci Resolve", key=f"btn_export_resolve_{episode_id}", width="stretch"):
                    res_export = export_clean_scroll_for_resolve(cr_content, episode_id)
                    st.success(f"Exported clean scroll to `{res_export['episode_artifact_path']}`" + (f" and Vault `{res_export['vault_artifact_path']}`!" if res_export.get("vault_artifact_path") else "!"))
            with col_cr_act2:
                clean_export_data = export_clean_scroll_for_resolve(cr_content, episode_id)
                st.download_button(
                    f"⬇ Download {episode_id}_credits_scroll_resolve.txt",
                    data=clean_export_data["clean_text"],
                    file_name=f"{episode_id}_credits_scroll_resolve.txt",
                    mime="text/plain",
                    key=f"dl_resolve_scroll_{episode_id}",
                    width="stretch",
                )

        cr_steering_notes = st.text_input(
            "Creative Steering Notes (optional)",
            value=state_data.get("credits_steering_notes", ""),
            placeholder="e.g. Lean harder into the Memeebles lore and the 57-second outro song bit...",
            key=f"cr_steering_{episode_id}",
        ).strip()
        if cr_steering_notes != state_data.get("credits_steering_notes", ""):
            state_data["credits_steering_notes"] = cr_steering_notes
            save_step_state(episode_id, state_data)

        if st.button("Generate Credit Scroll", key="btn_s6"):
            try:
                run_step6_credits(
                    episode_id,
                    podcast_episode_number=podcast_num_val,
                    guest_name=guest_val,
                    dry_run=dry_run_toggle,
                    provider=selected_provider,
                    model=clean_active_model,
                    thinking_level=active_thinking_level,
                    steering_notes=cr_steering_notes,
                )
                _sync_episode_widget_state(episode_id)
                st.rerun()
            except Exception as e:
                st.error(f"❌ Step 6 Failed: {e}")
                raw_err_file_s6 = ep_dir / "llm_raw_step6_credits.txt"
                if raw_err_file_s6.exists():
                    with open(raw_err_file_s6, "r", encoding="utf-8") as f:
                        raw_err_text_s6 = f.read()
                    if raw_err_text_s6.strip():
                        st.error("⚠️ Raw LLM Response:")
                        st.code(raw_err_text_s6, language="text")

        _render_external_llm_panel("step6_credits", episode_id, podcast_num_val, guest_val, provider=selected_provider, model=clean_active_model, thinking_level=active_thinking_level)

    # --- STEP 2 ---
    with st.expander("Step 2: Host Reviews & Synthesis", expanded=False):
        s2_info = steps_state.get("step2_reviews", {})
        st.write(f"**Status:** `{s2_info.get('status', 'pending')}` | **Updated:** `{s2_info.get('updated_at')}`")
        prov_s2 = s2_info.get("llm_provenance")
        if prov_s2:
            st.caption(f"🧠 **Model Provenance:** Generated with `{prov_s2.get('provider')}` / `{prov_s2.get('model')}` at {prov_s2.get('generated_at')}")

        if s2_info.get("logs"):
            st.code(s2_info["logs"], language="text")

        raw_err_file = ep_dir / "llm_raw_step2_reviews.txt"
        if raw_err_file.exists():
            with open(raw_err_file, "r", encoding="utf-8") as f:
                raw_err_text = f.read()
            if raw_err_text.strip():
                st.error("⚠️ Raw LLM Response (JSON Extraction Failed):")
                st.code(raw_err_text, language="text")

        rev_file = ep_dir / "reviews.json"
        if rev_file.exists():
            with open(rev_file, "r", encoding="utf-8") as f:
                rev_raw_str = f.read()
            new_rev_str = st.text_area(
                "Host & Guest Reviews JSON (editable)",
                value=rev_raw_str,
                height=320,
                key=f"txt_reviews_{episode_id}",
            )
            try:
                rev_json = json.loads(new_rev_str)
                if new_rev_str != rev_raw_str:
                    with open(rev_file, "w", encoding="utf-8") as f:
                        json.dump(rev_json, f, indent=2)
                # Run validator live
                v_rev = validate_reviews_data(rev_json, guest_name=guest_val)
                if v_rev["passed"]:
                    st.success("✅ Quality Gate: Rating bounds & host coverage verified. Standard numeric digits enforced.")
                else:
                    st.error(f"❌ Quality Gate Failed: {v_rev['errors']}")
                if v_rev.get("warnings"):
                    st.warning(f"⚠️ Quality Gate Warnings: {v_rev['warnings']}")
            except Exception as json_err:
                st.error(f"❌ Invalid JSON in Reviews editor: {json_err}")

        c_s2_1, c_s2_2 = st.columns(2)
        if c_s2_1.button("Synthesize Reviews Across 3 Chunks", key="btn_s2"):
            try:
                run_step2_reviews(
                    episode_id,
                    guest_name=guest_val,
                    dry_run=True,
                    provider=selected_provider,
                    model=clean_active_model,
                    use_existing_artifact=False,
                    thinking_level=active_thinking_level,
                )
                _sync_episode_widget_state(episode_id)
                st.rerun()
            except Exception as e:
                st.error(f"❌ Step 2 Synthesis Failed: {e}")
                raw_err_file = ep_dir / "llm_raw_step2_reviews.txt"
                if raw_err_file.exists():
                    with open(raw_err_file, "r", encoding="utf-8") as f:
                        raw_err_text = f.read()
                    if raw_err_text.strip():
                        st.error("⚠️ Raw LLM Response:")
                        st.code(raw_err_text, language="text")

        with c_s2_2:
            if not dry_run_toggle:
                if st.button("Push to Supabase (LIVE)", type="primary", key="btn_write_s2"):
                    if is_test_id:
                        st.error("BLOCKED: Test episode IDs cannot write to live database.")
                    else:
                        run_step2_reviews(
                            episode_id,
                            guest_name=guest_val,
                            dry_run=False,
                            confirm_phrase="PUBLISH TO PRODUCTION",
                            provider=selected_provider,
                            model=clean_active_model,
                            use_existing_artifact=True,
                        )
                        st.success("Host reviews pushed to Supabase!")
                        st.rerun()
            else:
                if st.button("Simulate Push (Dry Run)", key="btn_write_s2"):
                    run_step2_reviews(
                        episode_id,
                        guest_name=guest_val,
                        dry_run=True,
                        provider=selected_provider,
                        model=clean_active_model,
                        use_existing_artifact=True,
                    )
                    st.info("Simulated host reviews push to Supabase (Dry Run complete).")
                    st.rerun()

        _render_external_llm_panel("step2_reviews", episode_id, podcast_num_val, guest_val, provider=selected_provider, model=clean_active_model, thinking_level=active_thinking_level)

    # --- STEP 3 ---
    with st.expander("Step 3: Transcript Reassembly & Publish", expanded=False):
        s3_info = steps_state.get("step3_transcript_publish", {})
        st.write(f"**Status:** `{s3_info.get('status', 'pending')}` | **Updated:** `{s3_info.get('updated_at')}`")
        prov_s3 = s3_info.get("llm_provenance")
        if prov_s3:
            st.caption(f"🧠 **Model Provenance:** Generated with `{prov_s3.get('provider')}` / `{prov_s3.get('model')}` at {prov_s3.get('generated_at')}")
        if s3_info.get("logs"):
            st.code(s3_info["logs"], language="text")

        tr_file = ep_dir / "transcript.json"
        tr_json = {}
        if tr_file.exists():
            try:
                with open(tr_file, "r", encoding="utf-8") as f:
                    tr_json = json.load(f)
            except Exception:
                tr_json = {}

        initial_intro = state_data.get("transcript_intro") or tr_json.get("intro") or ""
        initial_seo = state_data.get("transcript_seo_description") or tr_json.get("seo_description") or ""

        if st.button("✨ Generate Intro, SEO & Section Headings (LLM)", key="btn_s3_gen_editorial"):
            try:
                with st.spinner("Generating episode-specific transcript intro, SEO description, and section headings..."):
                    gen_meta = generate_transcript_editorial_metadata(
                        episode_id,
                        provider=selected_provider,
                        model=clean_active_model,
                        thinking_level=active_thinking_level,
                    )
                    state_data["transcript_intro"] = gen_meta["intro"]
                    state_data["transcript_seo_description"] = gen_meta["seo_description"]
                    state_data["section_headings"] = gen_meta["section_headings"]
                    save_step_state(episode_id, state_data)
                    run_step3_transcript(
                        episode_id,
                        publish=False,
                        dry_run=True,
                        section_headings=gen_meta["section_headings"],
                        intro=gen_meta["intro"],
                        seo_description=gen_meta["seo_description"],
                        auto_generate_editorial=False,
                        provider=selected_provider,
                        model=clean_active_model,
                    )
                    _sync_episode_widget_state(episode_id)
                    st.rerun()
            except Exception as e:
                st.error(f"❌ Failed to generate transcript editorial metadata: {e}")

        intro = st.text_area(
            "Transcript Introduction (target: 100–200 words)",
            value=initial_intro,
            height=180,
            help=(
                "Write 100–200 words of editorial context for the transcript page. "
                "This should describe the actual discussion, recurring bits, and episode-specific stakes."
            ),
            key=f"mc_transcript_intro_{episode_id}",
        ).strip()
        seo_description = st.text_area(
            "SEO Description (target: 140–160 characters)",
            value=initial_seo,
            height=90,
            max_chars=160,
            help=(
                "Write a natural 140–160-character meta description. "
                "Use the episode title and real discussion details; do not keyword-stuff."
            ),
            key=f"mc_transcript_seo_description_{episode_id}",
        ).strip()

        state_data["transcript_intro"] = intro
        state_data["transcript_seo_description"] = seo_description

        v_ed = validate_transcript_editorial_metadata(intro, seo_description)
        intro_word_count = len(intro.split()) if intro else 0
        seo_char_count = len(seo_description)
        st.caption(f"📊 **Editorial Metrics:** Intro = `{intro_word_count}` words (target 100–200) | SEO Description = `{seo_char_count}` chars (target 140–160)")
        if v_ed["passed"] and not v_ed["warnings"]:
            st.success("✅ Quality Gate: Transcript Intro and SEO Description meet all live publish requirements.")
        else:
            if v_ed["errors"]:
                st.warning(f"⚠️ Editorial Gate (required before Live Publish): {'; '.join(v_ed['errors'])}")
            if v_ed["warnings"]:
                st.info(f"ℹ️ Editorial Length Advisory: {'; '.join(v_ed['warnings'])}")

        saved_headings = state_data.get("section_headings") or []
        tr_sections = tr_json.get("sections", [])
        if tr_json:
            st.write(f"**Total Words:** {tr_json.get('word_count', 0):,} | **Sections:** {len(tr_sections)}")

        sec_headings = []
        for s_i in range(3):
            sec_id = tr_sections[s_i].get("id") if s_i < len(tr_sections) else f"part-{s_i+1}"
            default_h = (
                (tr_sections[s_i].get("heading") if s_i < len(tr_sections) else None)
                or (saved_headings[s_i] if s_i < len(saved_headings) else None)
                or DEFAULT_SECTION_HEADINGS[s_i]
            )
            h_val = st.text_input(
                f"Section {s_i+1} Heading ({sec_id})",
                value=default_h,
                key=f"head_sec_{episode_id}_{s_i}",
            )
            sec_headings.append(h_val)

        state_data["section_headings"] = sec_headings
        save_step_state(episode_id, state_data)

        c_s3_1, c_s3_2 = st.columns(2)
        if c_s3_1.button("Reassemble & Validate Transcript (Auto-fills missing Intro/SEO/Headings)", key="btn_s3"):
            res_s3 = run_step3_transcript(
                episode_id,
                publish=False,
                dry_run=True,
                section_headings=sec_headings,
                intro=intro,
                seo_description=seo_description,
                auto_generate_editorial=True,
                provider=selected_provider,
                model=clean_active_model,
                thinking_level=active_thinking_level,
            )
            if res_s3.get("section_headings"):
                state_data["section_headings"] = res_s3["section_headings"]
                save_step_state(episode_id, state_data)
            _sync_episode_widget_state(episode_id)
            st.rerun()

        with c_s3_2:
            if not dry_run_toggle:
                if st.button("Push to Supabase (LIVE)", type="primary", key="btn_write_s3"):
                    if is_test_id:
                        st.error("BLOCKED: Test episode IDs cannot write to live database.")
                    else:
                        try:
                            res_s3 = run_step3_transcript(
                                episode_id,
                                publish=True,
                                dry_run=False,
                                section_headings=sec_headings,
                                intro=intro,
                                seo_description=seo_description,
                                auto_generate_editorial=True,
                                provider=selected_provider,
                                model=clean_active_model,
                                thinking_level=active_thinking_level,
                            )
                            if res_s3.get("section_headings"):
                                state_data["section_headings"] = res_s3["section_headings"]
                                save_step_state(episode_id, state_data)
                            _sync_episode_widget_state(episode_id)
                            st.success("Transcript published to Supabase!")
                            st.rerun()
                        except Exception as e:
                            st.error(f"❌ Step 3 Live Publish Failed: {e}")
            else:
                if st.button("Simulate Push (Dry Run)", key="btn_write_s3"):
                    res_s3 = run_step3_transcript(
                        episode_id,
                        publish=True,
                        dry_run=True,
                        section_headings=sec_headings,
                        intro=intro,
                        seo_description=seo_description,
                        auto_generate_editorial=True,
                        provider=selected_provider,
                        model=clean_active_model,
                        thinking_level=active_thinking_level,
                    )
                    if res_s3.get("section_headings"):
                        state_data["section_headings"] = res_s3["section_headings"]
                        save_step_state(episode_id, state_data)
                    _sync_episode_widget_state(episode_id)
                    st.info("Simulated transcript publish to Supabase (Dry Run complete).")
                    st.rerun()

        _render_external_llm_panel("step3_transcript_editorial", episode_id, podcast_num_val, guest_val, provider=selected_provider, model=clean_active_model, thinking_level=active_thinking_level)

    # --- STEP 4 ---
    with st.expander("Step 4: Episode Thumbnail (Fandom / Cloudinary)", expanded=False):
        s4_info = steps_state.get("step4_thumbnails", {})
        st.write(f"**Status:** `{s4_info.get('status', 'pending')}` | **Updated:** `{s4_info.get('updated_at')}`")
        if s4_info.get("logs"):
            st.code(s4_info["logs"], language="text")

        fandom_override = st.text_input(
            "Fandom Wiki Page Title Override (optional — leave blank for automatic OMDb + MediaWiki search fallback)",
            value=state_data.get("fandom_page_override", ""),
            placeholder="e.g. A Picture is Worth a 1,000 Bucks",
            key=f"fandom_override_{episode_id}",
        ).strip()
        if fandom_override != state_data.get("fandom_page_override", ""):
            state_data["fandom_page_override"] = fandom_override
            save_step_state(episode_id, state_data)

        th_file = ep_dir / "thumbnail.json"
        if th_file.exists():
            with open(th_file) as f:
                th_json = json.load(f)
            col_th_img, col_th_json = st.columns([1, 1.5])
            with col_th_img:
                cloud_obj = th_json.get("cloudinary") or {}
                fandom_obj = th_json.get("fandom") or {}
                is_mock_cloud = cloud_obj.get("is_mock", th_json.get("mock_upload", True))
                preview_url = (
                    (cloud_obj.get("secure_url") if not is_mock_cloud else None)
                    or fandom_obj.get("source_url")
                    or th_json.get("fandom_source_url")
                    or th_json.get("cloudinary_url")
                )
                if preview_url and "v1720000000" not in str(preview_url):
                    st.image(preview_url, caption=f"Preview ({'Cloudinary' if not is_mock_cloud else 'Fandom Source'})", width="stretch")
            with col_th_json:
                st.json(th_json)
            st.caption("Convention: YouTube thumbnail retained for Episodes page; Cloudinary URL stored for Reviews section only.")

        c_s4_1, c_s4_2, c_s4_3 = st.columns(3)
        if c_s4_1.button("Scrape Fandom (Mock Cloudinary)", key="btn_s4_mock"):
            try:
                run_step4_thumbnails(
                    episode_id,
                    episode_title=effective_episode_title,
                    season=season_val,
                    dry_run=True,
                    mock_upload=True,
                    fandom_page_override=fandom_override or None,
                )
                st.rerun()
            except Exception as e:
                st.error(f"❌ Step 4 Failed: {e}")

        if c_s4_2.button("Scrape Fandom & Upload to Cloudinary", key="btn_s4_cloud"):
            try:
                run_step4_thumbnails(
                    episode_id,
                    episode_title=effective_episode_title,
                    season=season_val,
                    dry_run=True,
                    mock_upload=False,
                    fandom_page_override=fandom_override or None,
                )
                st.success("Uploaded thumbnail to Cloudinary!")
                st.rerun()
            except Exception as e:
                st.error(f"❌ Cloudinary Upload Failed: {e}")

        with c_s4_3:
            if not dry_run_toggle:
                if st.button("Push to Supabase (LIVE)", type="primary", key="btn_write_s4"):
                    if is_test_id:
                        st.error("BLOCKED: Test episode IDs cannot write to live database.")
                    else:
                        try:
                            run_step4_thumbnails(
                                episode_id,
                                episode_title=effective_episode_title,
                                season=season_val,
                                dry_run=False,
                                mock_upload=False,
                                fandom_page_override=fandom_override or None,
                            )
                            st.success("Uploaded to Cloudinary & updated thumbnail record in Supabase!")
                            st.rerun()
                        except Exception as e:
                            st.error(f"❌ Step 4 Live Push Failed: {e}")
            else:
                if st.button("Simulate Push (Dry Run)", key="btn_write_s4"):
                    try:
                        run_step4_thumbnails(
                            episode_id,
                            episode_title=effective_episode_title,
                            season=season_val,
                            dry_run=True,
                            fandom_page_override=fandom_override or None,
                        )
                        st.info("Simulated thumbnail update in Supabase (Dry Run complete).")
                        st.rerun()
                    except Exception as e:
                        st.error(f"❌ Step 4 Failed: {e}")

    # --- STEP 6b ---
    with st.expander("Step 6b: Chapter Derivation (from alignment.json)", expanded=False):
        s6b_info = steps_state.get("step6b_chapters", {})
        st.write(f"**Status:** `{s6b_info.get('status', 'pending')}` | **Updated:** `{s6b_info.get('updated_at')}`")
        prov_s6b = s6b_info.get("llm_provenance")
        if prov_s6b:
            st.caption(f"🧠 **Model Provenance:** Generated with `{prov_s6b.get('provider')}` / `{prov_s6b.get('model')}` at {prov_s6b.get('generated_at')}")
        if s6b_info.get("logs"):
            st.code(s6b_info["logs"], language="text")

        chap_file = ep_dir / "chapters.txt"
        chap_content = ""
        if chap_file.exists():
            with open(chap_file) as f:
                chap_content = f.read()
            new_chap = st.text_area("Proposed YouTube Chapters (00:00 start, strictly ascending)", value=chap_content, height=180, key=f"txt_chapters_{episode_id}")
            if new_chap != chap_content:
                with open(chap_file, "w") as f:
                    f.write(new_chap)
                chap_content = new_chap

        if st.button("Derive Chapters from Alignment (Confidence >= 0.9)", key="btn_s6b"):
            run_step6b_chapters(episode_id, dry_run=dry_run_toggle, provider=selected_provider, model=clean_active_model)
            _sync_episode_widget_state(episode_id)
            st.rerun()

    # --- STEP 5 ---
    with st.expander("Step 5: YouTube Title & Description", expanded=False):
        s5_info = steps_state.get("step5_youtube", {})
        st.write(f"**Status:** `{s5_info.get('status', 'pending')}` | **Updated:** `{s5_info.get('updated_at')}`")
        prov_s5 = s5_info.get("llm_provenance")
        if prov_s5:
            st.caption(f"🧠 **Model Provenance:** Generated with `{prov_s5.get('provider')}` / `{prov_s5.get('model')}` at {prov_s5.get('generated_at')}")
            h_prov = prov_s5.get("humanizer")
            if isinstance(h_prov, dict):
                if h_prov.get("applied"):
                    think_tag = f", thinking={h_prov.get('thinking_level')}" if h_prov.get("thinking_level") else ""
                    st.caption(
                        f"✍️ **/humanizer Pass:** Applied with `{h_prov.get('provider')}` / `{h_prov.get('model')}{think_tag}` at {h_prov.get('humanized_at')}"
                    )
                elif h_prov.get("error"):
                    st.warning(f"⚠️ **/humanizer Pass Failed:** {h_prov.get('error')}")
                elif h_prov.get("skipped"):
                    st.caption(f"⏭️ **/humanizer Pass:** Skipped ({h_prov.get('reason', 'disabled')})")

        if s5_info.get("logs"):
            st.code(s5_info["logs"], language="text")

        raw_err_file_s5 = ep_dir / "llm_raw_step5_youtube.txt"
        if raw_err_file_s5.exists():
            with open(raw_err_file_s5, "r", encoding="utf-8") as f:
                raw_err_text_s5 = f.read()
            if raw_err_text_s5.strip():
                st.error("⚠️ Raw LLM Response (Generation/Formatting Failed):")
                st.code(raw_err_text_s5, language="text")

        raw_err_file_s5_hum = ep_dir / "llm_raw_step5_humanizer.txt"
        if raw_err_file_s5_hum.exists():
            raw_err_text_s5_hum = raw_err_file_s5_hum.read_text(encoding="utf-8")
            if raw_err_text_s5_hum.strip():
                st.error("⚠️ /humanizer Pass Error Details:")
                st.code(raw_err_text_s5_hum, language="text")

        yt_file = ep_dir / "youtube_description.txt"
        yt_draft_file = ep_dir / "youtube_description_draft.txt"
        yt_content = ""
        if yt_file.exists():
            with open(yt_file) as f:
                yt_content = f.read()
            new_desc = st.text_area("Publish-Ready YouTube Description (editable)", value=yt_content, height=260, key=f"txt_yt_desc_{episode_id}")
            if new_desc != yt_content:
                with open(yt_file, "w") as f:
                    f.write(new_desc)
                yt_content = new_desc

            # Run validator live on text area content
            v_yt = validate_youtube_description(yt_content)
            if v_yt["passed"]:
                st.success("✅ Quality Gate: 0 em/en/double-hyphen dashes, straight quotes only, 2-5 hashtags, zero banned words.")
            else:
                st.error(f"❌ Quality Gate Errors: {v_yt['errors']}")
            if v_yt["warnings"]:
                st.warning(f"⚠️ Quality Gate Warnings: {v_yt['warnings']}")

            if yt_draft_file.exists():
                draft_content = yt_draft_file.read_text(encoding="utf-8")
                if draft_content.strip() and draft_content.strip() != yt_content.strip():
                    with st.expander("🔍 Compare Pre-Humanizer Draft vs. Final", expanded=False):
                        comp_col1, comp_col2 = st.columns(2)
                        with comp_col1:
                            st.caption("Before `/humanizer`")
                            st.code(draft_content, language="text")
                        with comp_col2:
                            st.caption("After `/humanizer`")
                            st.code(yt_content, language="text")

            audit_file = ep_dir / "youtube_humanizer_audit.json"
            if audit_file.exists():
                try:
                    audit_doc = json.loads(audit_file.read_text(encoding="utf-8"))
                    tells_txt = (audit_doc.get("survived_tells") or "").strip()
                    first_rw_txt = (audit_doc.get("first_rewrite") or "").strip()
                    if tells_txt or first_rw_txt:
                        with st.expander("📋 /humanizer Self-Audit (Tells Caught & Fixed)", expanded=False):
                            if tells_txt:
                                st.markdown("**Tells that survived the first rewrite:**")
                                st.markdown(tells_txt)
                            if first_rw_txt:
                                st.markdown("**First rewrite (before final polish):**")
                                st.code(first_rw_txt, language="text")
                except Exception:
                    pass

        yt_steering_notes = st.text_input(
            "Editorial Steering / Focus Notes (optional)",
            value=state_data.get("youtube_steering_notes", ""),
            placeholder="e.g. Mention Memeebles and Carter Banks; keep Paragraph 3 punchy and casual...",
            key=f"yt_steering_{episode_id}",
        ).strip()
        if yt_steering_notes != state_data.get("youtube_steering_notes", ""):
            state_data["youtube_steering_notes"] = yt_steering_notes
            save_step_state(episode_id, state_data)

        auto_humanize_gen = st.checkbox(
            "Auto-run /humanizer skill after generating",
            value=True,
            key=f"chk_s5_humanize_{episode_id}",
        )

        if yt_file.exists():
            col_s5_gen, col_s5_hum = st.columns(2)
            gen_clicked = col_s5_gen.button("Generate Description with Injected Chapters", key="btn_s5", width="stretch")
            hum_clicked = col_s5_hum.button("✍️ Run /humanizer Pass on Current Description", key="btn_s5_humanize", width="stretch")
        else:
            gen_clicked = st.button("Generate Description with Injected Chapters", key="btn_s5")
            hum_clicked = False

        if gen_clicked:
            try:
                spinner_txt = (
                    "Generating YouTube description and running /humanizer..."
                    if auto_humanize_gen
                    else "Generating YouTube description..."
                )
                with st.spinner(spinner_txt):
                    run_step5_youtube(
                        episode_id,
                        guest_name=guest_val,
                        dry_run=dry_run_toggle,
                        provider=selected_provider,
                        model=clean_active_model,
                        run_humanizer=auto_humanize_gen,
                        thinking_level=active_thinking_level,
                        steering_notes=yt_steering_notes,
                    )
                _sync_episode_widget_state(episode_id)
                st.rerun()
            except Exception as e:
                st.error(f"❌ Step 5 Failed: {e}")
                raw_err_file_s5 = ep_dir / "llm_raw_step5_youtube.txt"
                if raw_err_file_s5.exists():
                    with open(raw_err_file_s5, "r", encoding="utf-8") as f:
                        raw_err_text_s5 = f.read()
                    if raw_err_text_s5.strip():
                        st.error("⚠️ Raw LLM Response:")
                        st.code(raw_err_text_s5, language="text")

        if hum_clicked:
            try:
                with st.spinner("Running /humanizer skill pass on current description..."):
                    run_humanize_youtube_description(
                        episode_id,
                        description_text=yt_content,
                        provider=selected_provider,
                        model=clean_active_model,
                        thinking_level=active_thinking_level,
                        steering_notes=yt_steering_notes,
                    )
                _sync_episode_widget_state(episode_id)
                st.rerun()
            except Exception as e:
                st.error(f"❌ /humanizer Pass Failed: {e}")

        _render_external_llm_panel("step5_youtube", episode_id, podcast_num_val, guest_val, provider=selected_provider, model=clean_active_model, thinking_level=active_thinking_level, steering_notes=yt_steering_notes)

    # --- STEP 7 ---
    with st.expander("Step 7: Podcast Feed Sync", expanded=False):
        s7_info = steps_state.get("step7_feed_sync", {})
        st.write(f"**Status:** `{s7_info.get('status', 'pending')}` | **Updated:** `{s7_info.get('updated_at')}`")
        if s7_info.get("logs"):
            st.code(s7_info["logs"], language="text")

        feed_file = ep_dir / "feed_sync.json"
        if feed_file.exists():
            with open(feed_file) as f:
                feed_json = json.load(f)
            st.json(feed_json)
            resolved_url = feed_json.get("resolved_canonical_podcast_url")
            if resolved_url:
                st.success(f"Canonical RSS.com episode page URL resolved: `{resolved_url}` (source: `{feed_json.get('canonical_url_source')}`)")
            else:
                st.warning("No valid canonical RSS.com episode page URL resolved.")

        if st.button("Run Feed Sync Check", key="btn_s7"):
            run_step7_feed_sync(
                episode_id,
                season=season_val,
                episode_number=episode_num_val,
                canonical_podcast_url=canonical_podcast_url,
                watch_status=watch_status_val,
                youtube_url=youtube_url_val,
                dry_run=dry_run_toggle,
            )
            st.rerun()

    # 5. Global Production Publish Replay Modal
    st.markdown("---")
    st.subheader("4. Global Production Publish Gate")
    st.caption("Replays all approved gated writes in order based on current mode toggle (Dry Run or Live). Lists every write before executing.")

    st.markdown(f"""
    **Writes that will be performed in sequence:**
    1. `episodes` table: Push OMDb metadata + set `watch_status = '{watch_status_val}'` (Step 1)
    2. `reviews` table: Upsert reviewed host reviews with normalized scores & verbatim notes; exclude guest (Step 2)
    3. `episode_transcripts` table: Publish reassembled transcript with intro, SEO description & custom section headings (Step 3)
    4. `episodes` table: Upload thumbnail to Cloudinary & update review section thumbnail URL (Step 4)
    5. `episodes` table: Verify canonical podcast URL & sync `watch_status = '{watch_status_val}'` (Step 7)
    """)

    cur_intro = state_data.get("transcript_intro", "")
    cur_seo = state_data.get("transcript_seo_description", "")
    cur_headings = state_data.get("section_headings") or list(DEFAULT_SECTION_HEADINGS)

    if not dry_run_toggle:
        if st.button("Push to Supabase (LIVE)", type="primary", width="stretch", key="btn_global_publish"):
            if is_test_id:
                st.error(f"BLOCKED: Episode ID '{episode_id}' is a test fixture. Live writes are permanently locked out.")
            else:
                with st.spinner("Executing full production publish replay..."):
                    try:
                        # 1. Step 1 live
                        s1_res = run_step1_metadata(
                            episode_id,
                            season_val,
                            episode_num_val,
                            dry_run=False,
                            confirm_phrase="PUBLISH TO PRODUCTION",
                            watch_status=watch_status_val,
                            youtube_url=youtube_url_val,
                            use_existing_artifact=True,
                        )
                        active_title = (s1_res.get("metadata") or {}).get("title") or effective_episode_title
                        # 2. Step 2 live (use existing reviewed artifact if present)
                        run_step2_reviews(
                            episode_id,
                            guest_name=guest_val,
                            dry_run=False,
                            confirm_phrase="PUBLISH TO PRODUCTION",
                            provider=selected_provider,
                            model=clean_active_model,
                            use_existing_artifact=True,
                            thinking_level=active_thinking_level,
                        )
                        # 3. Step 3 live
                        run_step3_transcript(
                            episode_id,
                            publish=True,
                            dry_run=False,
                            section_headings=cur_headings,
                            intro=cur_intro,
                            seo_description=cur_seo,
                            auto_generate_editorial=True,
                            provider=selected_provider,
                            model=clean_active_model,
                            thinking_level=active_thinking_level,
                        )
                        # 4. Step 4 live (real Cloudinary upload)
                        run_step4_thumbnails(
                            episode_id,
                            episode_title=active_title,
                            season=season_val,
                            dry_run=False,
                            mock_upload=False,
                            fandom_page_override=state_data.get("fandom_page_override") or None,
                        )
                        # 5. Step 7 live
                        run_step7_feed_sync(
                            episode_id,
                            season=season_val,
                            episode_number=episode_num_val,
                            canonical_podcast_url=canonical_podcast_url,
                            watch_status=watch_status_val,
                            youtube_url=youtube_url_val,
                            dry_run=False,
                        )
                        _sync_episode_widget_state(episode_id)
                        st.success("🏆 ALL PRODUCTION WRITES COMPLETED SUCCESSFULLY!")
                        st.rerun()
                    except Exception as e:
                        st.error(f"Global publish aborted on error: {e}")
    else:
        if st.button("Simulate Push (Dry Run)", width="stretch", key="btn_global_publish"):
            with st.spinner("Executing full simulated publish replay (Dry Run)..."):
                try:
                    # 1. Step 1 dry run
                    s1_res = run_step1_metadata(
                        episode_id,
                        season_val,
                        episode_num_val,
                        dry_run=True,
                        watch_status=watch_status_val,
                        youtube_url=youtube_url_val,
                        use_existing_artifact=True,
                    )
                    active_title = (s1_res.get("metadata") or {}).get("title") or effective_episode_title
                    # 2. Step 2 dry run
                    run_step2_reviews(
                        episode_id,
                        guest_name=guest_val,
                        dry_run=True,
                        provider=selected_provider,
                        model=clean_active_model,
                        use_existing_artifact=True,
                        thinking_level=active_thinking_level,
                    )
                    # 3. Step 3 dry run
                    run_step3_transcript(
                        episode_id,
                        publish=True,
                        dry_run=True,
                        section_headings=cur_headings,
                        intro=cur_intro,
                        seo_description=cur_seo,
                        auto_generate_editorial=True,
                        provider=selected_provider,
                        model=clean_active_model,
                        thinking_level=active_thinking_level,
                    )
                    # 4. Step 4 dry run
                    run_step4_thumbnails(
                        episode_id,
                        episode_title=active_title,
                        season=season_val,
                        dry_run=True,
                        fandom_page_override=state_data.get("fandom_page_override") or None,
                    )
                    # 5. Step 7 dry run
                    run_step7_feed_sync(
                        episode_id,
                        season=season_val,
                        episode_number=episode_num_val,
                        canonical_podcast_url=canonical_podcast_url,
                        watch_status=watch_status_val,
                        youtube_url=youtube_url_val,
                        dry_run=True,
                    )
                    _sync_episode_widget_state(episode_id)
                    st.info("🏆 ALL PUBLISHES SIMULATED SUCCESSFULLY (Dry Run)!")
                    st.rerun()
                except Exception as e:
                    st.error(f"Global dry run aborted on error: {e}")
