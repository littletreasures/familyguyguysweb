# Streamlit Mission Control Updates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Retheme Streamlit Mission Control to match `familyguyguys.com`, split transcript chunking (`Step 0a`) from final SRT alignment (`Step 0b`) with `<episode_id>chunk_1..3.txt` naming, add an attachment-first External LLM Prompt Builder & Paste-Back validator, remove forced spelled-out number constraints in Step 6/Step 2, fix Step 1 title auto-population, add Fandom Wiki search fallback, add DaVinci Resolve clean scroll export, and add a Glossary Term Spotter.

**Architecture:** We extend `admin-tools/pipeline/` with modular, unit-tested helpers (`glossary_spotter.py`, `prompt_builder.py`, `run_step0a_chunking` & `get_episode_chunk_paths` in `step0_transcript_prep.py`, `export_clean_scroll_for_resolve` in `step6_credits.py`, search fallback in `thumbnail_service.py`, and metadata title fallback in `state.py`) and a dedicated Neo-Brutalist theme layer (`admin-tools/theme.py` + `.streamlit/config.toml`) wired into `app.py` and `mission_control.py`.

**Tech Stack:** Python 3, Streamlit, `unittest`, MediaWiki API (`requests`), JSON/Markdown artifacts.

## Global Constraints

- Do not commit, push, or deploy unless explicitly requested (`AGENTS.md`).
- Never expose or log secrets or credentials.
- Preserve test-episode safety lockouts (`assert_safe_publish`, `is_test_episode_id`).
- Chunk filenames must use `<episode_id>chunk_1.txt`, `<episode_id>chunk_2.txt`, `<episode_id>chunk_3.txt` (with backward-compatible fallback to `chunk_1..3.txt`).
- External LLM prompts must NOT inline the full transcript chunks; they must instruct the LLM to read the attached `<episode_id>chunk_1..3.txt` files.

---

### Task 1: State Management & Step 1 Episode Title Auto-Populating Fix

**Files:**
- Modify: `admin-tools/pipeline/state.py`
- Test: `admin-tools/test_transcript_pipeline.py`

**Interfaces:**
- Produces:
  - `STEP_NAMES` including `"step0a_chunking"`
  - `load_episode_state(episode_id: str) -> Dict[str, Any]` (auto-populates `episode_title` from `episodes/<episode_id>/metadata.json` when blank in state; initializes `step0a_chunking` to `"done"` if chunk files already exist on disk)
  - `infer_default_paths(episode_id: str, season: Optional[int] = None, episode: Optional[int] = None) -> tuple[str, str]` (also checks `Episode Vault/<SxxExx>/` for `.srt` files)

- [ ] **Step 1: Write failing unit tests in `admin-tools/test_transcript_pipeline.py`**
- [ ] **Step 2: Run unit tests to verify they fail**
- [ ] **Step 3: Implement `state.py` updates**
- [ ] **Step 4: Run unit tests to verify they pass**

---

### Task 2: Pre-Edit Transcript Chunking (`Step 0a`) & `<episode_id>chunk_1..3.txt` Naming

**Files:**
- Modify: `admin-tools/pipeline/step0_transcript_prep.py`
- Modify: `admin-tools/pipeline/step2_reviews.py`
- Modify: `admin-tools/pipeline/step3_transcript.py`
- Modify: `admin-tools/pipeline/step5_youtube.py`
- Modify: `admin-tools/pipeline/step6_credits.py`
- Test: `admin-tools/test_step0_alignment.py`

**Interfaces:**
- Produces:
  - `get_episode_chunk_paths(episode_id: str, chunks_dir: Optional[Path] = None) -> List[Path]`
  - `run_step0a_chunking(episode_id: str, riverside_path: str, dry_run: bool = True) -> Dict[str, Any]`
- Consumes:
  - `parse_riverside_transcript`, `chunk_riverside_transcript`, `format_turns_to_riverside_text`

- [ ] **Step 1: Write failing unit tests for `run_step0a_chunking` and `get_episode_chunk_paths` in `admin-tools/test_step0_alignment.py`**
- [ ] **Step 2: Run unit tests to verify they fail**
- [ ] **Step 3: Implement `get_episode_chunk_paths` and `run_step0a_chunking` in `step0_transcript_prep.py` and update chunk readers in Steps 2, 3, 5, 6**
- [ ] **Step 4: Run unit tests to verify they pass**

---

### Task 3: Numeric Typography Cleanup (Step 6 Credit Scroll & Step 2 Reviews) + Resolve Scroll Export

**Files:**
- Modify: `admin-tools/skills/credit_scroll_skill.md`
- Modify: `admin-tools/pipeline/validators.py`
- Modify: `admin-tools/pipeline/step6_credits.py`
- Modify: `admin-tools/pipeline/step2_reviews.py`
- Modify: `admin-tools/transcript_review_skill.md`
- Test: `admin-tools/test_transcript_pipeline.py`
- Test: `admin-tools/test_review_validation.py`

**Interfaces:**
- Produces:
  - `validate_credit_scroll(text: str, podcast_episode_number: Optional[int] = None) -> Dict[str, Any]` (allows numeric digits in scroll body and countdown)
  - `export_clean_scroll_for_resolve(credits_markdown: str, episode_id: str) -> Dict[str, Any]`

- [ ] **Step 1: Write failing unit tests in `test_transcript_pipeline.py` and `test_review_validation.py`**
- [ ] **Step 2: Run unit tests to verify they fail**
- [ ] **Step 3: Update `validators.py`, `step6_credits.py`, `credit_scroll_skill.md`, `step2_reviews.py`, and `transcript_review_skill.md`**
- [ ] **Step 4: Run unit tests to verify they pass**

---

### Task 4: Step 4 Fandom Wiki Search Fallback (`thumbnail_service.py`)

**Files:**
- Modify: `admin-tools/thumbnail_service.py`
- Modify: `admin-tools/pipeline/step4_thumbnails.py`
- Test: `admin-tools/test_transcript_pipeline.py`

**Interfaces:**
- Produces:
  - `fetch_fandom_thumbnail(title: str, custom_page_title: Optional[str] = None) -> Dict[str, Any]` (falls back to `action=query&list=search` when exact title misses, e.g. `"A Picture Is Worth 1,000 Bucks"` -> `"A Picture is Worth a 1,000 Bucks"`)

- [ ] **Step 1: Write failing unit test for Fandom search fallback in `test_transcript_pipeline.py`**
- [ ] **Step 2: Run unit test to verify it fails**
- [ ] **Step 3: Implement search fallback in `thumbnail_service.py` and `custom_page_title` pass-through in `step4_thumbnails.py`**
- [ ] **Step 4: Run unit test to verify it passes**

---

### Task 5: Glossary Term Spotter & Attachment-First External LLM Prompt Builder

**Files:**
- Create: `admin-tools/pipeline/glossary_spotter.py`
- Create: `admin-tools/pipeline/prompt_builder.py`
- Test: `admin-tools/test_transcript_pipeline.py`

**Interfaces:**
- Produces:
  - `scan_transcript_for_glossary_terms(turns: List[Dict[str, Any]], episode_id: str, glossary_path: Optional[Path] = None) -> List[Dict[str, Any]]`
  - `build_external_llm_prompt(step_name: str, episode_id: str, podcast_episode_number: int = 8, guest_name: Optional[str] = None) -> str`
  - `ingest_external_llm_output(step_name: str, episode_id: str, raw_text: str, podcast_episode_number: int = 8, guest_name: Optional[str] = None) -> Dict[str, Any]`

- [ ] **Step 1: Write failing unit tests for `glossary_spotter.py` and `prompt_builder.py` in `test_transcript_pipeline.py`**
- [ ] **Step 2: Run unit tests to verify they fail**
- [ ] **Step 3: Implement `glossary_spotter.py` and `prompt_builder.py`**
- [ ] **Step 4: Run unit tests to verify they pass**

---

### Task 6: Website-Aligned Retheme (`theme.py`, `.streamlit/config.toml`) & `mission_control.py` UI Integration

**Files:**
- Modify: `admin-tools/.streamlit/config.toml`
- Create: `admin-tools/theme.py`
- Modify: `admin-tools/app.py`
- Modify: `admin-tools/mission_control.py`
- Test: `admin-tools/test_transcript_pipeline.py`

**Interfaces:**
- Produces:
  - `apply_fgg_theme() -> None` in `admin-tools/theme.py`
  - Updated `render_mission_control()` in `admin-tools/mission_control.py` with:
    - Top-of-render widget state sync (`_apply_pending_widget_sync(episode_id, state_data)`) fixing Step 1 title auto-population
    - File-existence badges under `Riverside Raw Transcript Path` and `Final-Edit SRT File Path`
    - `Step 0a: Raw Transcript Chunking (Pre-Edit)` expander with `<episode_id>chunk_1..3.txt` downloads, Finder reveal button, and Glossary Term Spotter results
    - `Step 0b: Final-Edit SRT Alignment` expander
    - `▶ Run Pre-Edit Pipeline (0a -> 1 -> 6 -> 2)` button alongside `▶ Run Full Pipeline`
    - External LLM Prompt Builder & Paste-Back sub-panels in Steps 6, 2, 3, and 5
    - Resolve Credit Scroll Clean Export button in Step 6
    - Optional Fandom Page Title Override in Step 4

- [ ] **Step 1: Write unit tests for widget state sync & UI helpers**
- [ ] **Step 2: Run unit tests to verify they fail**
- [ ] **Step 3: Implement `.streamlit/config.toml`, `theme.py`, `app.py`, and `mission_control.py`**
- [ ] **Step 4: Run full test suite across all `admin-tools/test_*.py` files to verify 100% pass rate**
