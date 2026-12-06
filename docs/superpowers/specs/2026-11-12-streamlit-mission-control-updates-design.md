# Design Spec: Streamlit Mission Control Retheme, Pre-Edit Chunking & Ecosystem Enhancements

**Date:** 2026-11-12  
**Status:** Draft for User Review  
**Scope:** `admin-tools/` (Streamlit UI, pipeline steps 0a/0b, 1, 2, 3, 4, 5, 6, validators, and tests)

---

## 1. Overview & Goals

This update upgrades the Family Guy Guys Streamlit Mission Control (`admin-tools/app.py` and `admin-tools/mission_control.py`) and its underlying pipeline modules to solve five core workflow needs:

1. **Website-Aligned Retheme (`familyguyguys.com`):** Style Streamlit to match the live website's Neo-Brutalist retro editorial aesthetic (`#f5f4f0` off-white background with subtle radial halftone dots, `#1a1a1a` ink borders and hard offset shadows, `#e8841a` orange primary buttons, `#1a6b6b` retro-TV teal badges, and `Neue Montreal` / `Special Elite` typography).
2. **Pre-Edit Transcript Chunking (`Step 0a`) Decoupled from Final SRT Alignment (`Step 0b`):** Allow chunking the raw Riverside `.txt` transcript into episode-prefixed files (`<episode_id>chunk_1.txt`, `<episode_id>chunk_2.txt`, `<episode_id>chunk_3.txt`) before the final video edit or `.srt` file exists, without failing Step 0 or altering `alignment.json`.
3. **External Subscription LLM Prompt Builder & Paste-Back Workflow:** Generate copy-ready prompts (skill instructions + episode metadata + host/guest context, **without** embedding the raw transcript chunks inline so character limits are never exceeded) paired with one-click access to attach `<episode_id>chunk_1..3.txt` and a paste-back validator/saver for Steps 6, 2, 3, and 5.
4. **Numeric Typography Cleanup (Step 6 Credit Scroll & Step 2 Reviews):**
   - **Step 6 (Fake Credit Scroll):** Remove the legacy "spelled-out numbers only / zero digits in body" restriction from `skills/credit_scroll_skill.md`, `pipeline/step6_credits.py`, and `pipeline/validators.py` (`validate_credit_scroll`), as the updated Resolve scroll font supports standard numeric digits (`443 Episodes Remaining`, `$0.00`, etc.).
   - **Step 2 (Host Reviews):** Update `pipeline/step2_reviews.py` and `transcript_review_skill.md` so prompt instructions and examples use standard numerals (`4.5`, `4.25 out of 5`, `95/100 bikinied Lois`) instead of imitating spelled-out ASR numbers (`"four out of five"`, `"ninety-five out of one hundred"`).
5. **Bug Fixes & Video Editing Ecosystem Enhancements:**
   - **Step 1 Auto-Populating Episode Title Fix:** Fix the Streamlit session-state lifecycle bug in `mission_control.py` where `_sync_episode_widget_state` popped `ep_title_<episode_id>` after widget instantiation, causing the empty frontend widget state to overwrite the freshly fetched OMDb title in `state/<episode_id>.json`.
   - **Episode Vault & SRT File-Existence Badges + Step 4 Fandom Search Fallback:** Show real-time file status badges below the intake paths and add a MediaWiki search fallback (`action=query&list=search`) in `thumbnail_service.py` so title variations like OMDb's `"A Picture Is Worth 1,000 Bucks"` vs. Fandom's `"A Picture is Worth a 1,000 Bucks"` resolve automatically.
   - **DaVinci Resolve Credit Scroll Export:** Export a clean, header-stripped credit scroll text file (`Episode Vault/<SxxExx>/<episode_id>_credits_scroll_resolve.txt`) formatted for Resolve `Text+`.
   - **Glossary Term Spotter:** Scan the episode's transcript turns against `glossary-data.json` terms/aliases and display matched running bits, speakers, timestamps, and whether the episode is already tagged in `glossary-data.json`.

---

## 2. Component Architecture & Data Flow

### 2.1 Website Theme Layer (`admin-tools/.streamlit/config.toml` & `admin-tools/theme.py`)
- **`admin-tools/.streamlit/config.toml`:**
  ```toml
  [theme]
  base = "light"
  primaryColor = "#e8841a"
  backgroundColor = "#f5f4f0"
  secondaryBackgroundColor = "#eae7df"
  textColor = "#1a1a1a"
  font = "sans serif"
  ```
- **`admin-tools/theme.py` (`apply_fgg_theme()`):**
  - Injects a scoped `<style>` sheet into `app.py` that mirrors `src/styles/main.css`:
    - Subtle halftone dot background (`radial-gradient(circle, #1a1a1a 1px, transparent 1px)` at `6px 6px`, low opacity).
    - Neo-brutalist card styling on `stExpander`, metric containers, and status cards (`border: 2px solid #1a1a1a`, `border-radius: 8px`, `box-shadow: 3px 3px 0px #1a1a1a`, `#ffffff` / `#f5f4f0` surfaces).
    - Pill-styled primary CTA buttons (`background: #e8841a`, `border: 2px solid #7a2b0f`, uppercase bold tracking, hover `#7a2b0f`).
    - Custom HTML header banner and compact step status pills using the site palette (`--teal: #1a6b6b`, `--orange: #e8841a`, `--maroon: #5c1a1a`, `--sky-blue: #8ecfdb`).

### 2.2 Split Step 0: `Step 0a` (Raw Transcript Chunking) & `Step 0b` (Final SRT Alignment)
- **Chunk File Naming Contract (`pipeline/step0_transcript_prep.py`):**
  - Primary chunk files written to `episodes/<episode_id>/chunks/`:
    - `<episode_id>chunk_1.txt` (e.g., `s02e11chunk_1.txt`)
    - `<episode_id>chunk_2.txt` (e.g., `s02e11chunk_2.txt`)
    - `<episode_id>chunk_3.txt` (e.g., `s02e11chunk_3.txt`)
  - For 100% backward compatibility with existing episodes and unit tests, `run_step0a_chunking()` also writes `chunk_1.txt`, `chunk_2.txt`, `chunk_3.txt` in `episodes/<episode_id>/chunks/`, and a shared helper `get_episode_chunk_paths(episode_id)` resolves `[<episode_id>chunk_1.txt, <episode_id>chunk_2.txt, <episode_id>chunk_3.txt]` (falling back to `chunk_1..3.txt` if an older episode only has the legacy names).
- **`run_step0a_chunking(episode_id, riverside_path, dry_run=True)`:**
  - Validates `riverside_path` exists, parses speaker turns via `parse_riverside_transcript()`, normalizes speaker handles (`peener_griffin` → `Tyler`, `sex_mcfarland` → `Collin`, `jason_hackett` → `Jason`), splits into 3 balanced turn-boundary chunks via `chunk_riverside_transcript()`, and writes `<episode_id>chunk_1..3.txt` (plus legacy `chunk_1..3.txt`).
  - Runs the **Glossary Term Spotter** (`scan_transcript_for_glossary_terms(raw_turns, episode_id)`) against `/Volumes/RetroSSD/SSD-Family-Guy-Guys-Storage/FamilyGuyWebsite/glossary-data.json` and saves `episodes/<episode_id>/glossary_hits.json`.
  - Updates `step0a_chunking` status to `"done"` in `state/<episode_id>.json` without requiring `srt_path` and without modifying `step0_transcript_prep` (Alignment) state or `alignment.json`.
- **`run_step0_prep(episode_id, riverside_path, srt_path, dry_run=True, known_cuts=None)` (Step 0b Alignment):**
  - Calls `run_step0a_chunking()` first so chunks are always fresh, then requires `srt_path` to exist and performs the 2-pass DP alignment, writing `transcript_srt_parsed.json`, `alignment.json`, and `unmatched_audit.md`, and updating `step0_transcript_prep` state.
- **UI Workflow in `mission_control.py`:**
  - Checklist shows both `Step 0a: Chunk` and `Step 0b: Align`.
  - Top bar includes two run buttons:
    - **`▶ Run Pre-Edit Pipeline (0a -> 1 -> 6 -> 2)`**: Runs Raw Chunking, OMDb Metadata, Credit Scroll, and Host Reviews when you only have the Riverside `.txt` and no final `.srt` yet.
    - **`▶ Run Full Pipeline (0a -> 0b -> 1 -> 2 -> 3 -> 4 -> 6b -> 5 -> 6 -> 7)`**: Runs the complete end-to-end pipeline once the final `.srt` is ready.

### 2.3 External Subscription LLM Prompt Builder & Paste-Back Workflow (`pipeline/prompt_builder.py`)
- **Attachment-First Prompt Generation (No Inline Transcript Dump):**
  - Instead of embedding 15,000+ words of transcript text inside the prompt (which hits web chat character limits), `build_external_llm_prompt(step_name, episode_id, ...)` generates a **concise, copy-ready prompt** containing:
    1. System role & full skill rules (`credit_scroll_skill.md`, `transcript_review_skill.md`, Step 3 editorial spec, or `youtube_description_skill.md`).
    2. Episode metadata from `metadata.json` / state (`Episode ID`, `Title`, `Season`, `Episode #`, `Podcast Episode #`, `Episodes Remaining = 461 - N`, `Plot Summary`, `Writers`, `Director`, `Guest Name`).
    3. Explicit file attachment instruction:
       > *"Attached to this message are the three chronological transcript chunks for this episode: `<episode_id>chunk_1.txt`, `<episode_id>chunk_2.txt`, and `<episode_id>chunk_3.txt`. Read all three attached files carefully before generating the response."*
- **UI Controls in Steps 6, 2, 3, and 5:**
  - Inside a collapsible **"📎 External LLM Workflow (Copy Prompt + Attach Chunks + Paste Response)"** sub-panel in each LLM step:
    - **Row of Attachment Helpers:** Download buttons for `<episode_id>chunk_1.txt`, `<episode_id>chunk_2.txt`, `<episode_id>chunk_3.txt` + a **"📂 Reveal Chunks in Finder"** button (runs `open -R` on `episodes/<episode_id>/chunks/<episode_id>chunk_1.txt` on macOS so you can drag all 3 files straight into Claude/ChatGPT).
    - **Copyable Prompt Code Block:** `st.code(prompt_text, language="markdown")` (which includes Streamlit's native one-click Copy button in the top-right corner).
    - **Paste-Back & Validate Box:** `st.text_area("Paste External LLM Output Here")` + **"📥 Save & Validate Pasted Output"** button:
      - **Step 6 (Credits):** Strips markdown code fences if present, writes `episodes/<episode_id>/credits.md`, runs `validate_credit_scroll()`, and marks `step6_credits` as `done` with `llm_provenance = {"provider": "external", "model": "manual-paste"}`.
      - **Step 2 (Reviews):** Extracts JSON via `_extract_json()`, runs `validate_reviews_data()`, writes `episodes/<episode_id>/reviews.json`, and updates `step2_reviews` state.
      - **Step 3 (Transcript Editorial):** Extracts JSON (`intro`, `seo_description`, `section_headings`), updates state, and reassembles `transcript.json`.
      - **Step 5 (YouTube Description):** Normalizes straight quotes and hyphens (`—`/`–`/`--` → ` - `), writes `episodes/<episode_id>/youtube_description.txt`, and runs `validate_youtube_description()`.

### 2.4 Numeric Typography Updates in Step 6 (Credits) & Step 2 (Reviews)
- **Step 6 (`skills/credit_scroll_skill.md`, `pipeline/step6_credits.py`, `pipeline/validators.py`):**
  - Remove `TYPOGRAPHY RULE (HARD CONSTRAINT — NEVER use numeric digits anywhere in the scroll body)` from `skills/credit_scroll_skill.md` and `step6_credits.py` prompt.
  - Replace with natural credit formatting guidance: numbers may be written naturally as standard digits (`443 Episodes Remaining`, `$0.00`, `100%`) or words.
  - In `step6_credits.py`, remove the forced `sanitize_scroll_body_digits(credits_text)` call so digits are preserved as generated (keep `sanitize_scroll_body_digits` importable as a deprecated no-op or optional helper only if called directly by legacy code).
  - In `pipeline/validators.py` (`validate_credit_scroll`), remove check #3 (`TYPOGRAPHY RULE VIOLATION: Numerical digits found in credit scroll body`) and allow either numeric (`f"{remaining} Episodes Remaining"`) or spelled-out countdowns in check #6.
- **Step 2 (`pipeline/step2_reviews.py` & `transcript_review_skill.md`):**
  - Why reviews had spelled-out numbers: Riverside ASR transcribes spoken ratings as words (`"four point two five"`, `"seventy out of a hundred"`), and both `step2_reviews.py` (`'Stated as ninety-five bikinied Lois out of one hundred'`) and `transcript_review_skill.md` (`"thirty-seven out of a hundred gigades"`, `"four bicuspids out of five"`) used spelled-out numbers in their prompt examples.
  - Update `step2_reviews.py` and `transcript_review_skill.md` to:
    1. Explicitly instruct the LLM: *"Write all numeric scores, ratings, and scales using standard numeric digits (e.g. `4.5`, `4.25 out of 5`, `95/100 bikinied Lois`) in both `review` and `rating_source_note`, converting any spelled-out ASR numbers from the transcript into digits."*
    2. Update all prompt examples in `step2_reviews.py` and `transcript_review_skill.md` to use digits (`95/100`, `4/5`, `37/100`).
    3. Keep `extract_quoted_score()` in `validators.py` supporting both digits and spelled-out words so existing saved `reviews.json` files continue to validate cleanly.

### 2.5 Bug Fixes & FGG Video Editing Enhancements
1. **Step 1 Episode Title Auto-Populating Fix (`mission_control.py` & `pipeline/state.py`):**
   - In `load_episode_state(episode_id)`, if `state["episode_title"]` is empty and `episodes/<episode_id>/metadata.json` exists with a non-empty `"title"`, automatically populate `state["episode_title"] = meta["title"]`.
   - In `_sync_episode_widget_state(episode_id)`, set a flag `st.session_state["_force_reload_widgets_for"] = episode_id` and pop the widget keys.
   - At the **very top of `render_mission_control()` (before any widgets are instantiated)**, if `_force_reload_widgets_for == episode_id`, load fresh `state_data` (and `metadata.json` fallback) and explicitly assign `st.session_state[f"ep_title_{episode_id}"] = state_data.get("episode_title", "")` (and the other synced widget keys) before `st.text_input` is called.
   - When `st.text_input("Episode Title (Family Guy)", key=f"ep_title_{episode_id}")` renders, also ensure an empty widget value never overwrites a non-empty `metadata.json` title unless edited.
2. **Episode Vault & SRT File-Existence Badges (`mission_control.py` & `pipeline/state.py`):**
   - Enhance `infer_default_paths()` in `pipeline/state.py` to also check `/Volumes/RetroSSD/SSD-Family-Guy-Guys-Storage/Episode Vault/<SxxExx>/` for `.srt` files in addition to `/Users/jrhackett/models/whisper/transcripts/`.
   - Render compact status badges directly below the `Riverside Raw Transcript Path` and `Final-Edit SRT File Path` inputs showing whether each file exists on disk, its size, and whether the episode is ready for **Pre-Edit Chunking (`Step 0a`)** or **Full Alignment (`Step 0b`)**.
3. **Step 4 Fandom Wiki Search Fallback (`thumbnail_service.py` & `mission_control.py`):**
   - In `fetch_fandom_thumbnail(title)`:
     - First try exact `titles=clean_title` with `redirects=1`.
     - If `pages` is missing or has no `original` image, query Fandom's MediaWiki search API (`action=query&list=search&srsearch=<clean_title>&srlimit=5&format=json`).
     - Match the best episode page candidate (comparing normalized alphanumeric tokens and preferring pages with `original` lead images) and re-query `prop=pageimages&piprop=original` for that resolved page title.
   - In `mission_control.py` Step 4 expander, also provide an optional `"Fandom Wiki Page Title Override (optional)"` input field in case an episode ever needs a manual wiki page title.
4. **DaVinci Resolve Credit Scroll Export (`pipeline/step6_credits.py` & `mission_control.py`):**
   - Add `export_clean_scroll_for_resolve(credits_markdown: str, episode_id: str) -> Tuple[str, Optional[Path]]`:
     - Strips markdown horizontal rules (`---`) into clean blank-line spacing, removes any markdown `#` prefixes or code fences, and writes to `/Volumes/RetroSSD/SSD-Family-Guy-Guys-Storage/Episode Vault/<SXXEXX>/<episode_id>_credits_scroll_resolve.txt` (if the Episode Vault folder exists) as well as `episodes/<episode_id>/<episode_id>_credits_scroll_resolve.txt`.
   - Expose a **"🎬 Export Clean Scroll to Episode Vault (for Resolve Text+)"** button and a direct download button in Step 6.
5. **Glossary Term Spotter (`pipeline/glossary_spotter.py` & `mission_control.py`):**
   - Reads `/Volumes/RetroSSD/SSD-Family-Guy-Guys-Storage/FamilyGuyWebsite/glossary-data.json`.
   - Scans the parsed Riverside transcript turns for each glossary entry's `term` and `aliases` (plus stem variations where appropriate).
   - Displays a **"📖 Official Glossary Terms Spotted"** table/card inside Step 0a and Step 3 showing:
     - Term name & category (`Running Gags`, `Catchphrases`, etc.)
     - Count of mentions & first timestamp / speaker (`e.g. Tyler at 14:22.1`)
     - Whether `<SxxExx>` is already listed in that term's `episodes` array in `glossary-data.json`.

---

## 3. Error Handling & Backward Compatibility

- **Existing Episode States (`s02e01`–`s02e11`, `s02e99`):**
  - `load_episode_state()` automatically initializes `step0a_chunking` in `state["steps"]` if absent; if `episodes/<episode_id>/chunks/chunk_1.txt` or `<episode_id>chunk_1.txt` already exists on disk, `step0a_chunking` defaults to `"done"`.
  - All downstream steps (`step2_reviews.py`, `step3_transcript.py`, `step5_youtube.py`, `step6_credits.py`) use `get_episode_chunk_paths(episode_id)` which checks `<episode_id>chunk_{i}.txt` first and falls back to `chunk_{i}.txt`.
- **Safety Gates Preserved:**
  - `assert_safe_publish(episode_id, dry_run)` and test-ID lockouts (`s02e99`, `*_test`) remain strictly enforced across all steps.

---

## 4. Testing & Verification Plan

- Update and run all unit test suites in `admin-tools/`:
  - `test_transcript_pipeline.py`: Verify `<episode_id>chunk_1..3.txt` generation in `run_step0a_chunking`, verify Step 6 credit scroll validation allows numeric digits, verify Step 1 title sync, and verify Fandom search fallback.
  - `test_review_validation.py`: Verify numeric score directives in `step2_reviews.py` and `transcript_review_skill.md`.
  - `test_step0_alignment.py`, `test_chapters.py`, `test_validation.py`, `test_step7_feed_sync.py`, `test_llm_client.py`: Confirm zero regressions.
