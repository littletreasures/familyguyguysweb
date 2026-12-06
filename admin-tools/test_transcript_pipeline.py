"""
test_transcript_pipeline.py — Unit tests for transcript ingestion, schema validation, derived field recalculation, and upsert payload preparation.
"""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))

from transcript_ingest import ingest_transcript_file, parse_riverside_text
from transcript_schema import validate_transcript_dict
from transcript_upsert import build_transcript_row


class TestTranscriptPipeline(unittest.TestCase):
    def test_ingest_creates_draft_with_null_published_at(self):
        sample_text = (
            "Jason (00:01.9)\n"
            "Yeah. let me make sure I got all my stuff in here.\n\n"
            "Collin (00:03.462)\n"
            "Yeah.\n"
        )
        with tempfile.NamedTemporaryFile(mode="w+", delete=False, encoding="utf-8") as tmp:
            tmp.write(sample_text)
            tmp_path = tmp.name

        try:
            doc = ingest_transcript_file(tmp_path, episode_id="s1e6", intro="Intro test")
            self.assertEqual(doc["status"], "draft")
            self.assertIsNone(doc["published_at"])
            self.assertEqual(doc["episode_id"], "s1e6")
            self.assertGreater(doc["word_count"], 0)
            self.assertIn("Jason [00:01]:", doc["plain_text"])
        finally:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)

    def test_publish_transition_assigns_published_at(self):
        draft_data = {
            "episode_id": "s1e6",
            "status": "draft",
            "published_at": None,
            "sections": [
                {
                    "id": "sec-1",
                    "heading": "Intro",
                    "start_seconds": 0.0,
                    "end_seconds": 30.0,
                    "entries": [
                        {"start_seconds": 0.0, "end_seconds": 15.0, "speaker": "Jason", "text": "Hello world"}
                    ]
                }
            ]
        }

        row = build_transcript_row(draft_data, publish=True)
        self.assertEqual(row["status"], "published")
        self.assertIsNotNone(row["published_at"])
        self.assertGreater(len(row["published_at"]), 10)

    def test_recalculate_derived_fields_ignores_caller_bogus_values(self):
        draft_data = {
            "episode_id": "s1e6",
            "status": "draft",
            "published_at": None,
            "plain_text": "BOGUS CALLER SUPPLIED TEXT",
            "word_count": 999999,
            "sections": [
                {
                    "id": "sec-1",
                    "heading": "Real Heading",
                    "start_seconds": 0.0,
                    "end_seconds": 30.0,
                    "entries": [
                        {"start_seconds": 0.0, "end_seconds": 10.0, "speaker": "Tyler", "text": "Genuine speech content"}
                    ]
                }
            ]
        }

        row = build_transcript_row(draft_data)
        self.assertNotEqual(row["plain_text"], "BOGUS CALLER SUPPLIED TEXT")
        self.assertIn("Genuine speech content", row["plain_text"])
        self.assertIn("## Real Heading", row["plain_text"])
        self.assertNotEqual(row["word_count"], 999999)
        self.assertEqual(row["word_count"], 8)

    def test_cannot_have_published_status_with_null_published_at(self):
        invalid_data = {
            "episode_id": "s1e6",
            "status": "published",
            "published_at": None,
            "sections": [
                {
                    "id": "sec-1",
                    "heading": "Real Heading",
                    "start_seconds": 0.0,
                    "end_seconds": 30.0,
                    "entries": [
                        {"start_seconds": 0.0, "end_seconds": 10.0, "speaker": "Tyler", "text": "Genuine speech content"}
                    ]
                }
            ]
        }

        with self.assertRaises(ValueError):
            validate_transcript_dict(invalid_data)

    def test_preserve_existing_published_at_on_edits(self):
        existing_row = {"published_at": "2020-01-01T00:00:00Z"}
        updated_data = {
            "episode_id": "s1e6",
            "status": "published",
            "published_at": "2026-08-26T12:00:00Z",
            "sections": [
                {
                    "id": "sec-1",
                    "heading": "Real Heading",
                    "start_seconds": 0.0,
                    "end_seconds": 30.0,
                    "entries": [
                        {"start_seconds": 0.0, "end_seconds": 10.0, "speaker": "Tyler", "text": "Genuine speech content"}
                    ]
                }
            ]
        }

        row = build_transcript_row(updated_data, existing_db_row=existing_row)
        self.assertEqual(row["published_at"], "2020-01-01T00:00:00Z")

    def test_step6_credits_gracefully_proceeds_without_chunk_1(self):
        """Verifies Step 6 credit scroll generation gracefully proceeds when chunks/chunk_1.txt is absent."""
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        from pipeline.step6_credits import run_step6_credits

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            with patch("pipeline.step6_credits.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.step6_credits.update_step_state"), \
                 patch("pipeline.step6_credits.generate_text", side_effect=Exception("LLM offline")):
                res = run_step6_credits("s99e99_test", podcast_episode_number=12, dry_run=True)
                self.assertEqual(res["status"], "done")
                self.assertTrue((tmp_path / "credits.md").exists())
                self.assertEqual(res["body_digits_count"], 0)
                self.assertIn("Twelve", res["credits"])

    def _setup_mock_chunks(self, base_dir: Path):
        chunks_dir = base_dir / "chunks"
        chunks_dir.mkdir(parents=True, exist_ok=True)
        (chunks_dir / "chunk_1.txt").write_text("Jason (00:01.0)\nCold open discussion starts here.\n", encoding="utf-8")
        (chunks_dir / "chunk_2.txt").write_text("Collin (01:00.0)\nAct two discussion and analysis.\n", encoding="utf-8")
        (chunks_dir / "chunk_3.txt").write_text("Tyler (02:00.0)\nFinal ratings and wrap up.\n", encoding="utf-8")
        return chunks_dir

    def test_intro_and_seo_description_survive_run_step3_transcript(self):
        from pathlib import Path
        from unittest.mock import patch
        import json
        from pipeline.step3_transcript import run_step3_transcript

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            chunks_dir = self._setup_mock_chunks(tmp_path)
            with patch("pipeline.step3_transcript.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.step3_transcript.update_step_state"), \
                 patch("pipeline.step3_transcript.upsert_transcript"):
                res = run_step3_transcript(
                    "s02e05",
                    publish=False,
                    dry_run=True,
                    chunks_dir=str(chunks_dir),
                    intro="A detailed editorial introduction describing the episode stakes and bits.",
                    seo_description="A natural meta description covering the review discussion.",
                )
                self.assertEqual(res["status"], "done")
                artifact_path = tmp_path / "transcript.json"
                self.assertTrue(artifact_path.exists())
                with open(artifact_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                self.assertEqual(data["intro"], "A detailed editorial introduction describing the episode stakes and bits.")
                self.assertEqual(data["seo_description"], "A natural meta description covering the review discussion.")

    def test_live_publish_with_blank_intro_fails(self):
        from pathlib import Path
        from unittest.mock import patch
        from pipeline.step3_transcript import run_step3_transcript

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            chunks_dir = self._setup_mock_chunks(tmp_path)
            with patch("pipeline.step3_transcript.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.step3_transcript.update_step_state"), \
                 patch("pipeline.step3_transcript.upsert_transcript"):
                with self.assertRaises(ValueError) as ctx:
                    run_step3_transcript(
                        "s02e05",
                        publish=True,
                        dry_run=False,
                        chunks_dir=str(chunks_dir),
                        intro="",
                        seo_description="Join Collin, Tyler, and Jason as they review Family Guy episode 5 with ratings and in-depth discussion breakdown.",
                    )
                self.assertIn("Transcript intro is required for a live publish", str(ctx.exception))

    def test_live_publish_with_blank_seo_description_fails(self):
        from pathlib import Path
        from unittest.mock import patch
        from pipeline.step3_transcript import run_step3_transcript

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            chunks_dir = self._setup_mock_chunks(tmp_path)
            with patch("pipeline.step3_transcript.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.step3_transcript.update_step_state"), \
                 patch("pipeline.step3_transcript.upsert_transcript"):
                with self.assertRaises(ValueError) as ctx:
                    run_step3_transcript(
                        "s02e05",
                        publish=True,
                        dry_run=False,
                        chunks_dir=str(chunks_dir),
                        intro="A full editorial intro describing the episode discussions and recurring jokes.",
                        seo_description="",
                    )
                self.assertIn("SEO description is required for a live publish", str(ctx.exception))

    def test_dry_run_transcript_assembly_succeeds_without_editorial_metadata(self):
        from pathlib import Path
        from unittest.mock import patch
        import json
        from pipeline.step3_transcript import run_step3_transcript

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            chunks_dir = self._setup_mock_chunks(tmp_path)
            with patch("pipeline.step3_transcript.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.step3_transcript.update_step_state"), \
                 patch("pipeline.step3_transcript.upsert_transcript"):
                res = run_step3_transcript(
                    "s02e05",
                    publish=False,
                    dry_run=True,
                    chunks_dir=str(chunks_dir),
                    intro="",
                    seo_description="",
                )
                self.assertEqual(res["status"], "done")
                artifact_path = tmp_path / "transcript.json"
                self.assertTrue(artifact_path.exists())
                with open(artifact_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                self.assertIsNone(data["intro"])
                self.assertIsNone(data["seo_description"])

    def test_custom_section_headings_appear_in_emitted_json(self):
        from pathlib import Path
        from unittest.mock import patch
        import json
        from pipeline.step3_transcript import run_step3_transcript

        custom_headings = [
            "Part 1: The Grand Opening",
            "Part 2: Deep Dive Discussion",
            "Part 3: Final Scores and Outro",
        ]
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            chunks_dir = self._setup_mock_chunks(tmp_path)
            with patch("pipeline.step3_transcript.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.step3_transcript.update_step_state"), \
                 patch("pipeline.step3_transcript.upsert_transcript"):
                res = run_step3_transcript(
                    "s02e05",
                    publish=False,
                    dry_run=True,
                    chunks_dir=str(chunks_dir),
                    section_headings=custom_headings,
                )
                self.assertEqual(res["status"], "done")
                artifact_path = tmp_path / "transcript.json"
                with open(artifact_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                headings = [s["heading"] for s in data["sections"]]
                self.assertEqual(headings, custom_headings)

    def test_valid_intro_and_seo_survive_build_transcript_row(self):
        from transcript_upsert import build_transcript_row

        raw_data = {
            "episode_id": "s02e05",
            "status": "draft",
            "intro": "Editorial context intro",
            "seo_description": "Custom SEO meta description",
            "sections": [
                {
                    "id": "sec-1",
                    "heading": "Part 1",
                    "start_seconds": 0.0,
                    "end_seconds": 20.0,
                    "entries": [
                        {"start_seconds": 0.0, "end_seconds": 10.0, "speaker": "Jason", "text": "Speech"}
                    ]
                }
            ]
        }
        row = build_transcript_row(raw_data)
        self.assertEqual(row["intro"], "Editorial context intro")
        self.assertEqual(row["seo_description"], "Custom SEO meta description")

    def test_validate_transcript_editorial_metadata_helper(self):
        from pipeline.step3_transcript import validate_transcript_editorial_metadata

        # Empty fields fail
        v_empty = validate_transcript_editorial_metadata("", "")
        self.assertFalse(v_empty["passed"])
        self.assertEqual(len(v_empty["errors"]), 2)

        # Word count warning on intro
        v_short_intro = validate_transcript_editorial_metadata(
            "Short intro with only eight words right here.",
            "A" * 150,
        )
        self.assertTrue(v_short_intro["passed"])
        self.assertTrue(any("recommended range is 100–200" in w for w in v_short_intro["warnings"]))

        # Character count warning on SEO
        v_short_seo = validate_transcript_editorial_metadata(
            "Word " * 120,
            "Too short SEO description",
        )
        self.assertTrue(v_short_seo["passed"])
        self.assertTrue(any("recommended range is 140–160" in w for w in v_short_seo["warnings"]))

        # Ideal ranges pass cleanly with no warnings
        v_ideal = validate_transcript_editorial_metadata(
            "Word " * 120,
            "X" * 150,
        )
        self.assertTrue(v_ideal["passed"])
        self.assertEqual(len(v_ideal["errors"]), 0)
        self.assertEqual(len(v_ideal["warnings"]), 0)

    def test_default_gemini_model_is_argon(self):
        import config
        from llm_client import get_available_models

        self.assertEqual(config.GEMINI_MODEL, "gemini-4-argon")
        self.assertEqual(config.DEFAULT_PROVIDER_MODELS["gemini"], "gemini-4-argon")
        models = get_available_models("gemini")
        self.assertEqual(models[0], "gemini-4-argon")
        self.assertIn("gemini-4-carbon", models)
        self.assertIn("gemini-3.8-flash", models)

    def test_extract_quoted_score_handles_out_of_one_hundred(self):
        from pipeline.validators import extract_quoted_score

        self.assertEqual(
            extract_quoted_score("75 John Mayer sphere demons out of one hundred", 100),
            75.0,
        )
        self.assertEqual(
            extract_quoted_score("Stated as ninety-five bikinied Lois out of one hundred", 100),
            95.0,
        )
        self.assertEqual(
            extract_quoted_score("3.5 out of five", 5),
            3.5,
        )

    def test_auto_generate_editorial_metadata_in_step3(self):
        from pathlib import Path
        from unittest.mock import patch
        import json
        from pipeline.step3_transcript import run_step3_transcript

        mock_llm_json = json.dumps({
            "intro": " ".join(["word"] * 135),
            "seo_description": "Jason, Tyler, and Collin break down Family Guy Season 2 Episode 8 I Am Peter Hear Me Roar with cold open banter, plot highlights, and host ratings.",
            "section_headings": [
                "Part 1: Cold Open & Death Camp Sentence",
                "Part 2: Sensitivity Training & Thelma vs. Lois",
                "Part 3: Host Ratings & Final Verdict",
            ],
        })
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            chunks_dir = self._setup_mock_chunks(tmp_path)
            with patch("pipeline.step3_transcript.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.step3_transcript.update_step_state"), \
                 patch("pipeline.step3_transcript.load_step_state", return_value={}), \
                 patch("pipeline.step3_transcript.save_step_state"), \
                 patch("pipeline.step3_transcript.upsert_transcript"), \
                 patch("pipeline.step3_transcript.generate_text", return_value=mock_llm_json):
                res = run_step3_transcript(
                    "s02e08",
                    publish=False,
                    dry_run=True,
                    chunks_dir=str(chunks_dir),
                    intro="",
                    seo_description="",
                    auto_generate_editorial=True,
                )
                self.assertEqual(res["status"], "done")
                self.assertTrue(res["intro"].startswith("word "))
                self.assertIn("I Am Peter Hear Me Roar", res["seo_description"])
                self.assertEqual(
                    res["section_headings"][0],
                    "Part 1: Cold Open & Death Camp Sentence",
                )

    def test_step4_thumbnails_uploads_to_cloudinary_on_live_run(self):
        from pathlib import Path
        from unittest.mock import patch
        from pipeline.step4_thumbnails import run_step4_thumbnails

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            with patch("pipeline.step4_thumbnails.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.step4_thumbnails.update_step_state"), \
                 patch("pipeline.step4_thumbnails.fetch_fandom_thumbnail", return_value={"fandom_page": "I Am Peter, Hear Me Roar", "source_url": "https://static.wikia.nocookie.net/familyguy/images/test.jpg", "width": 1280, "height": 720}), \
                 patch("pipeline.step4_thumbnails.upload_thumbnail_to_cloudinary", return_value={"public_id": "family-guy/episodes/s02e08", "secure_url": "https://res.cloudinary.com/demo/image/upload/v1/family-guy/episodes/s02e08.jpg"}) as mock_cloud, \
                 patch("pipeline.step4_thumbnails.update_episode_thumbnail_record", return_value={"status": "updated"}) as mock_db:
                res = run_step4_thumbnails(
                    "s02e08",
                    episode_title="I Am Peter, Hear Me Roar",
                    season=2,
                    dry_run=False,
                )
                self.assertEqual(res["status"], "done")
                self.assertFalse(res["thumbnail"]["cloudinary"]["is_mock"])
                mock_cloud.assert_called_once()
                mock_db.assert_called_once()

    def test_step2_use_existing_artifact_skips_resynthesis(self):
        from pathlib import Path
        from unittest.mock import patch
        import json
        from pipeline.step2_reviews import run_step2_reviews

        existing_reviews = {
            "episode_id": "s02e08",
            "reviews": [
                {
                    "host_name": "Jason",
                    "rating": 3.5,
                    "rating_source_note": "3.5 out of 5",
                    "rating_terminology": "Gloria Allreds",
                    "rating_scale_max": 5,
                    "review": "I really enjoyed the courtroom scenes and the sensitivity camp.",
                    "pull_quote": "Look at that courtroom.",
                },
                {
                    "host_name": "Collin",
                    "rating": 3.0,
                    "rating_source_note": "3 out of 5",
                    "rating_terminology": "Cougar attacks",
                    "rating_scale_max": 5,
                    "review": "I thought the cougar bit in the woods was hilarious.",
                    "pull_quote": "Watch out for the cougar.",
                },
                {
                    "host_name": "Tyler",
                    "rating": 3.75,
                    "rating_source_note": "75 sphere demons out of one hundred",
                    "rating_terminology": "Sphere demons",
                    "rating_scale_max": 100,
                    "review": "I gave this seventy-five sphere demons because the ending landed well.",
                    "pull_quote": "Sphere demons everywhere.",
                },
            ],
        }
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            with open(tmp_path / "reviews.json", "w", encoding="utf-8") as f:
                json.dump(existing_reviews, f)
            with patch("pipeline.step2_reviews.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.step2_reviews.update_step_state"), \
                 patch("pipeline.step2_reviews.upsert_reviews") as mock_upsert, \
                 patch("pipeline.step2_reviews.synthesize_reviews_from_chunks") as mock_synth:
                res = run_step2_reviews(
                    "s02e08",
                    dry_run=False,
                    confirm_phrase="PUBLISH TO PRODUCTION",
                    use_existing_artifact=True,
                )
                self.assertEqual(res["status"], "done")
                mock_synth.assert_not_called()
                mock_upsert.assert_called_once()

    def test_load_episode_state_backfills_episode_title_from_metadata_json(self):
        from pathlib import Path
        from unittest.mock import patch
        import json
        from pipeline.state import load_episode_state

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            state_dir = tmp_path / "state"
            ep_dir = tmp_path / "episodes" / "s02e11"
            state_dir.mkdir(parents=True, exist_ok=True)
            ep_dir.mkdir(parents=True, exist_ok=True)

            # State file has empty episode_title (reproducing the s02e11 bug)
            with open(state_dir / "s02e11.json", "w", encoding="utf-8") as f:
                json.dump({"episode_id": "s02e11", "episode_title": "", "steps": {}}, f)

            # metadata.json has the fetched OMDb title
            with open(ep_dir / "metadata.json", "w", encoding="utf-8") as f:
                json.dump({"id": "s02e11", "title": "A Picture Is Worth 1,000 Bucks"}, f)

            with patch("pipeline.state.STATE_DIR", state_dir), \
                 patch("pipeline.state.DEFAULT_EPISODES_ROOT", tmp_path / "episodes"):
                loaded = load_episode_state("s02e11")
                self.assertEqual(loaded["episode_title"], "A Picture Is Worth 1,000 Bucks")
                self.assertIn("step0a_chunking", loaded["steps"])

    def test_validate_credit_scroll_allows_numeric_digits_in_body_and_countdown(self):
        from pipeline.validators import validate_credit_scroll

        sample_scroll_with_digits = """FAMILY GUY GUYS
Episode #18: "A Picture Is Worth 1,000 Bucks"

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

Associate Producer
Tyler Simpson (100% Vibes)

Research Consultant
Collin Brown

Studio Sound Check
Jason Hackett

---

Department of 1,000 Bucks Valuation
Peter Griffin Art Appraisal Board

Stewie Gay Watch 2000 Task Force
Collin Brown

---

Patreon Monthly Gross Revenue
$0.00

 Charity Auction Legal Reserve
$100,000,000.00

Department of 24-Hour Paint Fumes
Quahog Art Gallery

Executive Vice President of 99 Problems
Tyler Simpson

---

No Mall Portraits Were Harmed During Production

This Podcast Is Not Affiliated With Seth MacFarlane
(He Doesn't Know We're Doing This)
(Please Don't Tell Him)

---

443 Episodes Remaining

Stay Freakin' Sweet."""
        res = validate_credit_scroll(sample_scroll_with_digits, podcast_episode_number=18)
        self.assertTrue(res["passed"], f"Expected pass with digits, got errors: {res['errors']}")
        self.assertEqual(res["errors"], [])

    def test_export_clean_scroll_for_resolve_strips_dividers_and_saves_file(self):
        from pathlib import Path
        from unittest.mock import patch
        from pipeline.step6_credits import export_clean_scroll_for_resolve

        md_scroll = (
            "# FAMILY GUY GUYS\n"
            "Episode #18\n\n"
            "---\n\n"
            "**HOSTED BY**\n"
            "Jason Hackett\n\n"
            "***\n\n"
            "__PRODUCED BY__ and *EDITED BY*\n"
            "`Jason Hackett`\n"
        )
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            with patch("pipeline.step6_credits.get_episodes_dir", return_value=tmp_path):
                out = export_clean_scroll_for_resolve(md_scroll, "s02e11", vault_root=tmp_path / "vault")
                self.assertNotIn("---", out["clean_text"])
                self.assertNotIn("*", out["clean_text"])
                self.assertNotIn("_", out["clean_text"])
                self.assertNotIn("`", out["clean_text"])
                self.assertIn("FAMILY GUY GUYS", out["clean_text"])
                self.assertIn("HOSTED BY", out["clean_text"])
                self.assertIn("PRODUCED BY and EDITED BY", out["clean_text"])
                self.assertTrue(Path(out["episode_artifact_path"]).exists())

    def test_fetch_fandom_thumbnail_falls_back_to_search_on_exact_title_mismatch(self):
        from unittest.mock import patch, MagicMock
        from thumbnail_service import fetch_fandom_thumbnail

        # 1st call: exact title "A Picture Is Worth 1,000 Bucks" -> missing
        resp_missing = MagicMock()
        resp_missing.json.return_value = {
            "query": {"pages": [{"title": "A Picture Is Worth 1,000 Bucks", "missing": True}]}
        }
        # 2nd call: search API -> returns "A Picture is Worth a 1,000 Bucks"
        resp_search = MagicMock()
        resp_search.json.return_value = {
            "query": {"search": [{"title": "A Picture is Worth a 1,000 Bucks"}]}
        }
        # 3rd call: pageimages for "A Picture is Worth a 1,000 Bucks" -> found!
        resp_found = MagicMock()
        resp_found.json.return_value = {
            "query": {
                "pages": [
                    {
                        "title": "A Picture is Worth a 1,000 Bucks",
                        "original": {
                            "source": "https://static.wikia.nocookie.net/familyguy/images/s02e11.jpg",
                            "width": 1280,
                            "height": 720,
                        },
                    }
                ]
            }
        }

        with patch("thumbnail_service.requests.get", side_effect=[resp_missing, resp_search, resp_found]) as mock_get:
            res = fetch_fandom_thumbnail("A Picture Is Worth 1,000 Bucks")
            self.assertEqual(res["fandom_page"], "A Picture is Worth a 1,000 Bucks")
            self.assertEqual(res["source_url"], "https://static.wikia.nocookie.net/familyguy/images/s02e11.jpg")
            self.assertEqual(mock_get.call_count, 3)

    def test_glossary_spotter_finds_terms_and_checks_existing_references(self):
        from pipeline.glossary_spotter import scan_transcript_for_glossary_terms

        turns = [
            {"speaker": "Tyler", "time_str": "12:34.0", "start_seconds": 754.0, "text": "Wait, is there some chubtext in this scene?"},
            {"speaker": "Jason", "time_str": "25:10.0", "start_seconds": 1510.0, "text": "As a total structurehead, I loved how the A-plot and B-plot collided."},
        ]
        hits = scan_transcript_for_glossary_terms(turns, "s02e11")
        hit_ids = {h["id"] for h in hits}
        self.assertIn("chubtext", hit_ids)
        self.assertIn("structurehead", hit_ids)
        chub_hit = next(h for h in hits if h["id"] == "chubtext")
        self.assertEqual(chub_hit["first_speaker"], "Tyler")
        self.assertEqual(chub_hit["first_timestamp"], "12:34.0")
        self.assertFalse(chub_hit["already_referenced_for_episode"])

    def test_external_llm_prompt_builder_excludes_inline_transcript_and_references_attached_chunks(self):
        from pathlib import Path
        from unittest.mock import patch
        import json
        from pipeline.prompt_builder import build_external_llm_prompt, ingest_external_llm_output

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            chunks_dir = tmp_path / "chunks"
            chunks_dir.mkdir(parents=True, exist_ok=True)
            secret_inline_marker = "UNIQUE_INLINE_TRANSCRIPT_SENTENCE_DO_NOT_EMBED_999"
            (chunks_dir / "s02e11chunk_1.txt").write_text(f"Jason (00:01.0)\n{secret_inline_marker}\n", encoding="utf-8")
            (chunks_dir / "s02e11chunk_2.txt").write_text("Collin (10:00.0)\nMid episode discussion.\n", encoding="utf-8")
            (chunks_dir / "s02e11chunk_3.txt").write_text("Tyler (20:00.0)\nFinal ratings 4.5 out of 5.\n", encoding="utf-8")
            with open(tmp_path / "metadata.json", "w", encoding="utf-8") as f:
                json.dump({"id": "s02e11", "season": 2, "episode_number": 11, "title": "A Picture Is Worth 1,000 Bucks"}, f)

            with patch("pipeline.prompt_builder.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.prompt_builder.load_step_state", return_value={"season": 2, "episode": 11, "podcast_episode_number": 18, "episode_title": "A Picture Is Worth 1,000 Bucks"}):
                prompt_s6 = build_external_llm_prompt("step6_credits", "s02e11", podcast_episode_number=18)
                self.assertIn("s02e11chunk_1.txt", prompt_s6)
                self.assertIn("s02e11chunk_2.txt", prompt_s6)
                self.assertIn("s02e11chunk_3.txt", prompt_s6)
                self.assertIn("A Picture Is Worth 1,000 Bucks", prompt_s6)
                self.assertNotIn(secret_inline_marker, prompt_s6)

                prompt_s2 = build_external_llm_prompt("step2_reviews", "s02e11")
                self.assertIn("s02e11chunk_1.txt", prompt_s2)
                self.assertNotIn(secret_inline_marker, prompt_s2)

    def test_sync_and_apply_pending_widget_state_updates_episode_title(self):
        import streamlit as st
        from mission_control import _sync_episode_widget_state, _apply_pending_widget_sync

        st.session_state["ep_title_s02e11"] = ""
        _sync_episode_widget_state("s02e11")
        fresh_state = {"episode_id": "s02e11", "episode_title": "A Picture Is Worth 1,000 Bucks"}
        _apply_pending_widget_sync("s02e11", fresh_state)
        self.assertEqual(st.session_state.get("ep_title_s02e11"), "A Picture Is Worth 1,000 Bucks")

    def test_theme_css_contains_website_palette_variables(self):
        from pathlib import Path
        from theme import get_fgg_theme_css

        css = get_fgg_theme_css()
        self.assertIn("#f5f4f0", css)
        self.assertIn("#e8841a", css)
        self.assertIn("#1a6b6b", css)
        self.assertIn("#1a1a1a", css)
        config_toml = (Path(__file__).parent / ".streamlit" / "config.toml").read_text(encoding="utf-8")
        self.assertIn("#e8841a", config_toml)
        self.assertIn("#f5f4f0", config_toml)

    def test_step6_credits_sends_full_chunks_for_cloud_provider(self):
        from pathlib import Path
        from unittest.mock import patch
        from pipeline.step6_credits import run_step6_credits

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            chunks_dir = tmp_path / "chunks"
            chunks_dir.mkdir(parents=True, exist_ok=True)
            tail_markers = {
                1: "TAIL_MARKER_CHUNK_1_CHRIS_KATTAN_MANGO",
                2: "TAIL_MARKER_CHUNK_2_CRICKET_FOUR_CATS",
                3: "TAIL_MARKER_CHUNK_3_SPOONING_ON_SPOONER",
            }
            filler = "Jason (00:10.0)\n" + ("Filler dialogue line for testing chunk length.\n" * 200)
            for idx, marker in tail_markers.items():
                (chunks_dir / f"s02e12chunk_{idx}.txt").write_text(
                    f"{filler}\nTyler (10:00.0)\n{marker}\n",
                    encoding="utf-8",
                )

            captured = {}

            def fake_generate(prompt, **kwargs):
                captured["prompt"] = prompt
                return """FAMILY GUY GUYS
Episode #19: "Fifteen Minutes of Shame"

---

**HOSTED BY**
Jason Hackett, Tyler Simpson, Collin Brown

**PRODUCED BY**
Jason Hackett

**EDITED BY**
Jason Hackett

**THEME MUSIC BY**
Jason Hackett

---

**LEAD ANCHOR**
Jason Hackett

**GIGGLE TRACKS**
Tyler Simpson

**FUNNY STUFF**
Collin Brown

---

**MANGO VERIFICATION BOARD**
Chris Kattan

**FELINE LOGISTICS**
Cricket

**SPOONING OVERSIGHT**
Collin Brown & Tyler Simpson

---

**PATREON REVENUE**
$0.00

**DISCOUNTED CANDY FUND**
Jason Hackett

**GUNS DOMAIN COUNCIL**
Guns.com

**THERAPIST RATING BOARD**
Pending

---

No Cats Were Harmed During Production

This Podcast Is Not Affiliated With Seth MacFarlane
(He Doesn't Know We're Doing This)
(Please Don't Tell Him)

---

442 Episodes Remaining

Stay Freakin' Sweet."""

            with patch("pipeline.step6_credits.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.step6_credits.load_step_state", return_value={"season": 2, "episode": 12, "episode_title": "Fifteen Minutes of Shame"}), \
                 patch("pipeline.step6_credits.update_step_state"), \
                 patch("pipeline.step6_credits.generate_text", side_effect=fake_generate):
                res = run_step6_credits("s02e12", podcast_episode_number=19, dry_run=True, provider="gemini", model="gemini-4-neon")

            self.assertEqual(res["status"], "done")
            for marker in tail_markers.values():
                self.assertIn(marker, captured["prompt"])

    def test_step5_youtube_sends_full_chunks_and_forbids_rating_spoilers(self):
        from pathlib import Path
        from unittest.mock import patch
        from pipeline.step5_youtube import run_step5_youtube

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            chunks_dir = tmp_path / "chunks"
            chunks_dir.mkdir(parents=True, exist_ok=True)
            tail_markers = {
                1: "YT_TAIL_MARKER_CHUNK_1_GUNS_DOT_COM",
                2: "YT_TAIL_MARKER_CHUNK_2_MENTAT_MOMENT",
                3: "YT_TAIL_MARKER_CHUNK_3_POTTY_AWARD",
            }
            filler = "Jason (00:10.0)\n" + ("Filler dialogue line for YouTube context length.\n" * 200)
            for idx, marker in tail_markers.items():
                (chunks_dir / f"s02e12chunk_{idx}.txt").write_text(
                    f"{filler}\nCollin (20:00.0)\n{marker}\n",
                    encoding="utf-8",
                )
            (tmp_path / "chapters.txt").write_text("00:00 Cold Open\n05:00 Episode Recap\n", encoding="utf-8")

            captured = {"calls": []}
            draft_resp = """Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" podcast recap — it's not just a recap, it's a reality TV breakdown.

The guys talk through Mayor Adam West's Quahog history lesson, a Sheridan loop debate, and why you should always visit Guns.com instead of Gun.com.

Family Guy Guys is a comedy rewatch podcast covering every Family Guy episode in broadcast order.

TIMESTAMPS
00:00 Cold Open
05:00 Episode Recap

Which Griffin family member got done dirtiest by MTV editing? Tell us below or visit https://familyguyguys.com for full episode transcripts.

#FamilyGuy #FamilyGuyGuys #Podcast"""

            humanized_raw_resp = """### First rewrite
Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" recap: Jason, Collin, and Tyler watch the Griffins get their own MTV reality show.

### Tells that survived the first rewrite
- Restored crisp pacing and avoided "it's not just X, it's Y".

### Final rewrite
Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" podcast recap: Jason, Collin, and Tyler break down the Griffins getting their own MTV reality show.

The guys talk through Mayor Adam West's Quahog history lesson, a Sheridan loop debate, and why you should always visit Guns.com instead of Gun.com.

Family Guy Guys is a comedy rewatch podcast covering every Family Guy episode in broadcast order.

[[CHAPTERS_BLOCK]]

Who got done dirtiest by MTV editing? Drop a comment or visit https://familyguyguys.com for full transcripts.

#FamilyGuy #FamilyGuyGuys #Podcast"""

            expected_final = """Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" podcast recap: Jason, Collin, and Tyler break down the Griffins getting their own MTV reality show.

The guys talk through Mayor Adam West's Quahog history lesson, a Sheridan loop debate, and why you should always visit Guns.com instead of Gun.com.

Family Guy Guys is a comedy rewatch podcast covering every Family Guy episode in broadcast order.

TIMESTAMPS
00:00 Cold Open
05:00 Episode Recap

Who got done dirtiest by MTV editing? Drop a comment or visit https://familyguyguys.com for full transcripts.

#FamilyGuy #FamilyGuyGuys #Podcast"""

            def fake_generate(prompt, **kwargs):
                captured["calls"].append({"prompt": prompt, "kwargs": kwargs})
                return draft_resp if len(captured["calls"]) == 1 else humanized_raw_resp

            with patch("pipeline.step5_youtube.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.step5_youtube.load_step_state", return_value={"season": 2, "episode": 12, "episode_title": "Fifteen Minutes of Shame"}), \
                 patch("pipeline.step5_youtube.update_step_state"), \
                 patch("pipeline.step5_youtube.generate_text", side_effect=fake_generate):
                res = run_step5_youtube("s02e12", dry_run=True, provider="gemini", model="gemini-4-neon")

            self.assertEqual(res["status"], "done")
            self.assertTrue(res["humanized"])
            self.assertEqual(len(captured["calls"]), 2)
            for marker in tail_markers.values():
                self.assertIn(marker, captured["calls"][0]["prompt"])
            self.assertNotIn("2-3 body paragraphs", captured["calls"][0]["prompt"])
            self.assertIn("Do NOT include ratings, numeric scores, or final verdicts", captured["calls"][0]["prompt"])
            self.assertIn("Not X but Y", captured["calls"][1]["kwargs"].get("system_instruction", ""))
            self.assertEqual(captured["calls"][1]["kwargs"].get("thinking_level"), "high")
            self.assertIn("it's not just a recap, it's a reality TV breakdown", captured["calls"][1]["prompt"])
            self.assertIn("[[CHAPTERS_BLOCK]]", captured["calls"][1]["prompt"])
            self.assertIn("Which Griffin family member got done dirtiest", captured["calls"][1]["prompt"])
            self.assertNotIn("00:00 Cold Open", captured["calls"][1]["prompt"])
            self.assertIn("it's not just a recap", (tmp_path / "youtube_description_draft.txt").read_text(encoding="utf-8"))
            self.assertEqual((tmp_path / "youtube_description.txt").read_text(encoding="utf-8"), expected_final)
            self.assertTrue((tmp_path / "youtube_humanizer_audit.json").exists())
            self.assertIn("survived_tells", res)
            self.assertIn("Restored crisp pacing", res["survived_tells"])

    def test_step5_youtube_can_skip_humanizer(self):
        from pathlib import Path
        from unittest.mock import patch
        from pipeline.step5_youtube import run_step5_youtube

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            chunks_dir = tmp_path / "chunks"
            chunks_dir.mkdir(parents=True, exist_ok=True)
            for idx in (1, 2, 3):
                (chunks_dir / f"s02e12chunk_{idx}.txt").write_text("Jason (00:10.0)\nTest line.\n", encoding="utf-8")
            (tmp_path / "chapters.txt").write_text("00:00 Cold Open\n05:00 Episode Recap\n", encoding="utf-8")

            calls = []

            def fake_generate(prompt, **kwargs):
                calls.append(prompt)
                return """Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" podcast recap: Jason, Collin, and Tyler cover the Griffins' MTV reality show.

The guys discuss Mayor Adam West and Guns.com.

Family Guy Guys is a comedy rewatch podcast covering every Family Guy episode in broadcast order.

TIMESTAMPS
00:00 Cold Open
05:00 Episode Recap

Which Griffin got the worst edit? Visit https://familyguyguys.com for full transcripts.

#FamilyGuy #FamilyGuyGuys #Podcast"""

            with patch("pipeline.step5_youtube.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.step5_youtube.load_step_state", return_value={"season": 2, "episode": 12, "episode_title": "Fifteen Minutes of Shame"}), \
                 patch("pipeline.step5_youtube.update_step_state"), \
                 patch("pipeline.step5_youtube.generate_text", side_effect=fake_generate):
                res = run_step5_youtube("s02e12", dry_run=True, provider="gemini", model="gemini-4-neon", run_humanizer=False)

            self.assertEqual(res["status"], "done")
            self.assertFalse(res["humanized"])
            self.assertEqual(len(calls), 1)

    def test_ingest_external_youtube_runs_humanizer_pass(self):
        from pathlib import Path
        from unittest.mock import patch
        from pipeline.prompt_builder import ingest_external_llm_output

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            pasted_draft = """Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" podcast recap — it's not just a recap, it's an MTV ambush.

Jason, Collin, and Tyler cover the Griffins' reality show disaster and Guns.com.

Family Guy Guys is a comedy rewatch podcast covering every Family Guy episode in broadcast order.

TIMESTAMPS
00:00 Cold Open
05:00 Episode Recap

Tell us your favorite gag or visit https://familyguyguys.com for full transcripts.

#FamilyGuy #FamilyGuyGuys #Podcast"""

            humanized_prose_only = """### First rewrite
Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" recap: Jason, Collin, and Tyler cover the Griffins' MTV reality show.

### Tells that survived the first rewrite
- Cut the not-X-but-Y opener and tightened the CTA.

### Final rewrite
Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" podcast recap: Jason, Collin, and Tyler break down the Griffins' MTV reality show.

The guys cover Mayor Adam West, the Sheridan loop debate, and Guns.com.

Family Guy Guys is a comedy rewatch podcast covering every Family Guy episode in broadcast order.

[[CHAPTERS_BLOCK]]

Drop your favorite gag below or read the full transcript at https://familyguyguys.com.

#FamilyGuy #FamilyGuyGuys #Podcast"""

            expected_reassembled = """Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" podcast recap: Jason, Collin, and Tyler break down the Griffins' MTV reality show.

The guys cover Mayor Adam West, the Sheridan loop debate, and Guns.com.

Family Guy Guys is a comedy rewatch podcast covering every Family Guy episode in broadcast order.

TIMESTAMPS
00:00 Cold Open
05:00 Episode Recap

Drop your favorite gag below or read the full transcript at https://familyguyguys.com.

#FamilyGuy #FamilyGuyGuys #Podcast"""

            captured = {}

            def fake_generate(prompt, **kwargs):
                captured["prompt"] = prompt
                captured["kwargs"] = kwargs
                return humanized_prose_only

            with patch("pipeline.prompt_builder.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.prompt_builder.update_step_state"), \
                 patch("pipeline.step5_youtube.generate_text", side_effect=fake_generate):
                res = ingest_external_llm_output(
                    "step5_youtube",
                    "s02e12",
                    pasted_draft,
                    provider="gemini",
                    model="gemini-4-neon",
                    thinking_level="high",
                )

            self.assertEqual(res["status"], "done")
            self.assertTrue(res["humanized"])
            self.assertIsNone(res["humanizer_error"])
            self.assertEqual(res["artifact_path"], str(tmp_path / "youtube_description.txt"))
            self.assertIn("Not X but Y", captured["kwargs"].get("system_instruction", ""))
            self.assertEqual(captured["kwargs"].get("thinking_level"), "high")
            self.assertIn("MTV ambush", captured["prompt"])
            self.assertIn("[[CHAPTERS_BLOCK]]", captured["prompt"])
            self.assertIn("Tell us your favorite gag", captured["prompt"])
            self.assertNotIn("00:00 Cold Open", captured["prompt"])
            self.assertEqual((tmp_path / "youtube_description_draft.txt").read_text(encoding="utf-8"), pasted_draft)
            self.assertEqual((tmp_path / "youtube_description.txt").read_text(encoding="utf-8"), expected_reassembled)
            self.assertTrue((tmp_path / "youtube_humanizer_audit.json").exists())

    def test_ingest_external_youtube_preserves_draft_on_humanizer_error(self):
        from pathlib import Path
        from unittest.mock import patch
        from pipeline.prompt_builder import ingest_external_llm_output

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            pasted_draft = """Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" podcast recap: Jason, Collin, and Tyler cover the Griffins' MTV reality show.

The guys cover Mayor Adam West and Guns.com.

Family Guy Guys is a comedy rewatch podcast covering every Family Guy episode in broadcast order.

TIMESTAMPS
00:00 Cold Open
05:00 Episode Recap

Tell us your favorite gag or visit https://familyguyguys.com for full transcripts.

#FamilyGuy #FamilyGuyGuys #Podcast"""

            with patch("pipeline.prompt_builder.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.prompt_builder.update_step_state"), \
                 patch("pipeline.step5_youtube.generate_text", side_effect=ConnectionError("oMLX server is unreachable")):
                res = ingest_external_llm_output(
                    "step5_youtube",
                    "s02e12",
                    pasted_draft,
                    provider="omlx",
                    model="local-test",
                )

            self.assertEqual(res["status"], "error")
            self.assertFalse(res["humanized"])
            self.assertIn("oMLX server is unreachable", res["humanizer_error"])
            self.assertEqual((tmp_path / "youtube_description_draft.txt").read_text(encoding="utf-8"), pasted_draft)
            self.assertEqual((tmp_path / "youtube_description.txt").read_text(encoding="utf-8"), pasted_draft)

    def test_run_humanize_youtube_description_standalone(self):
        from pathlib import Path
        from unittest.mock import patch
        from pipeline.step5_youtube import run_humanize_youtube_description

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            initial_desc = """Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" podcast recap: it's not just funny, it's a deep dive.

Jason, Collin, and Tyler talk about MTV.

Family Guy Guys is a comedy rewatch podcast.

TIMESTAMPS
00:00 Cold Open
05:00 Episode Recap

Visit https://familyguyguys.com for transcripts.

#FamilyGuy #FamilyGuyGuys"""
            (tmp_path / "youtube_description.txt").write_text(initial_desc, encoding="utf-8")

            humanized_prose_only = """### First rewrite
Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" recap: Jason, Collin, and Tyler cover the Griffins' MTV reality show.

### Tells that survived the first rewrite
- Replaced generic "deep dive" framing and tightened CTA.

### Final rewrite
Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" podcast recap: Jason, Collin, and Tyler break down the Griffins' MTV reality show.

The guys talk about Mayor Adam West and Guns.com.

Family Guy Guys is a comedy rewatch podcast covering every episode in order.

[[CHAPTERS_BLOCK]]

Read the full transcript at https://familyguyguys.com.

#FamilyGuy #FamilyGuyGuys"""

            expected_desc = """Family Guy Season 2 Episode 12 "Fifteen Minutes of Shame" podcast recap: Jason, Collin, and Tyler break down the Griffins' MTV reality show.

The guys talk about Mayor Adam West and Guns.com.

Family Guy Guys is a comedy rewatch podcast covering every episode in order.

TIMESTAMPS
00:00 Cold Open
05:00 Episode Recap

Read the full transcript at https://familyguyguys.com.

#FamilyGuy #FamilyGuyGuys"""

            with patch("pipeline.step5_youtube.get_episodes_dir", return_value=tmp_path), \
                 patch("pipeline.step5_youtube.load_step_state", return_value={"steps": {"step5_youtube": {"llm_provenance": {"provider": "external", "model": "manual-paste", "generated_at": "2026-11-25T00:00:00Z"}}}}), \
                 patch("pipeline.step5_youtube.update_step_state"), \
                 patch("pipeline.step5_youtube.generate_text", return_value=humanized_prose_only):
                res = run_humanize_youtube_description("s02e12", provider="gemini", model="gemini-4-neon")

            self.assertEqual(res["status"], "done")
            self.assertTrue(res["humanized"])
            self.assertEqual((tmp_path / "youtube_description_draft.txt").read_text(encoding="utf-8"), initial_desc)
            self.assertEqual((tmp_path / "youtube_description.txt").read_text(encoding="utf-8"), expected_desc)

    def test_youtube_section_splitting_and_humanizer_parser(self):
        from pipeline.step5_youtube import (
            CHAPTERS_PLACEHOLDER,
            split_youtube_description_sections,
            mask_chapters_for_humanizer,
            restore_chapters_after_humanizer,
            parse_humanizer_response,
        )

        with_chapters = """Paragraph one.

Paragraph two.

CHAPTERS
00:00 Cold Open
12:34 Recap

Visit https://familyguyguys.com.

This podcast is not affiliated with Fox.

#FamilyGuy #Podcast"""
        sec = split_youtube_description_sections(with_chapters)
        self.assertEqual(sec["top_prose"], "Paragraph one.\n\nParagraph two.")
        self.assertEqual(sec["chapters_block"], "CHAPTERS\n00:00 Cold Open\n12:34 Recap")
        self.assertEqual(sec["post_chapters_tail"], "Visit https://familyguyguys.com.\n\nThis podcast is not affiliated with Fox.\n\n#FamilyGuy #Podcast")

        masked, locked_ch = mask_chapters_for_humanizer(with_chapters)
        self.assertEqual(locked_ch, "CHAPTERS\n00:00 Cold Open\n12:34 Recap")
        self.assertIn(CHAPTERS_PLACEHOLDER, masked)
        self.assertIn("Visit https://familyguyguys.com.", masked)
        self.assertIn("This podcast is not affiliated with Fox.", masked)
        self.assertNotIn("00:00 Cold Open", masked)

        # Model rewrites both top prose AND CTA/disclaimer while keeping placeholder
        rewritten_with_placeholder = """New prose.

[[CHAPTERS_BLOCK]]

Read more at https://familyguyguys.com.

We are not affiliated with Fox.

#FamilyGuy #Podcast"""
        restored = restore_chapters_after_humanizer(rewritten_with_placeholder, locked_ch)
        self.assertEqual(
            restored,
            "New prose.\n\nCHAPTERS\n00:00 Cold Open\n12:34 Recap\n\nRead more at https://familyguyguys.com.\n\nWe are not affiliated with Fox.\n\n#FamilyGuy #Podcast",
        )

        # Fallback if model drops [[CHAPTERS_BLOCK]] placeholder
        dropped_placeholder = """New prose.

Read more at https://familyguyguys.com.

#FamilyGuy #Podcast"""
        restored_fallback = restore_chapters_after_humanizer(dropped_placeholder, locked_ch)
        self.assertEqual(
            restored_fallback,
            "New prose.\n\nCHAPTERS\n00:00 Cold Open\n12:34 Recap\n\nRead more at https://familyguyguys.com.\n\n#FamilyGuy #Podcast",
        )

        # When there are no chapters, nothing is locked out of /humanizer
        no_chapters = """Paragraph one.

Paragraph two.

This podcast is not affiliated with Fox.

#FamilyGuy #Podcast"""
        masked2, locked2 = mask_chapters_for_humanizer(no_chapters)
        self.assertEqual(locked2, "")
        self.assertEqual(masked2, no_chapters)

        raw_3part = """### First rewrite
First draft here.

---

### Tells that survived the first rewrite
- One tell caught.

---

### Final rewrite
Clean final prose."""
        parsed = parse_humanizer_response(raw_3part)
        self.assertEqual(parsed["first_rewrite"], "First draft here.")
        self.assertEqual(parsed["survived_tells"], "- One tell caught.")
        self.assertEqual(parsed["final_rewrite"], "Clean final prose.")

    def test_validate_credit_scroll_accepts_uppercased_bold_tier1_headings(self):
        from pipeline.validators import validate_credit_scroll

        neon_style_scroll = """FAMILY GUY GUYS
Episode #19: "Fifteen Minutes of Shame"

---

**HOSTED BY**
Jason Hackett, Tyler Simpson, Collin Brown

**PRODUCED BY**
Jason Hackett

**EDITED BY**
Jason Hackett

**THEME MUSIC BY**
Jason Hackett

---

**STUDIO VIEW & SOUNDBOARD OPERATIONS**
Jason Hackett

**BACKGROUND GIGGLING & REACTION TRACKS**
Tyler Simpson

**HUMOROUS OBSERVATIONS CONSULTANT**
Collin Brown

---

**CAST HIERARCHY & MAIN CHARACTER AUDIT**
Tyler's Coworker (Two-Reel Review Board)

**SHERIDAN LOOP CERTIFICATION COMMITTEE**
2 of 3 Loops Approved

**UNAUTHORIZED HALLOWEEN CANDY PROCUREMENT**
Jason Hackett

---

**SENIOR VICE PRESIDENT OF COWORKER REEL DEFENSIVENESS**
Tyler Simpson ("First Off...")

**DEPARTMENT OF GAGGER-BE-GAGGING OVERSIGHT**
Commission on Insufficient J-More

**EMERGENCY MEG REPLACEMENT CASTING**
MTV Standards & Practices

**NET PATREON REVENUE THIS EPISODE**
$0.00

---

No Unsuspecting Landlords or Children's Halloween Stashes Were Harmed During Production

This Podcast Is Not Affiliated With Seth MacFarlane
(He Doesn't Know We're Doing This)
(Please Don't Tell Him)

---

442 Episodes Remaining

Committed to Looping Until It Becomes Funny Again."""
        res = validate_credit_scroll(neon_style_scroll, podcast_episode_number=19)
        self.assertTrue(res["passed"], f"Expected pass for uppercase Tier 1 headings, got errors: {res['errors']}")
        self.assertEqual(res["errors"], [])

    def test_glossary_spotter_matches_aka_aliases_and_special_punctuation(self):
        from pipeline.glossary_spotter import scan_transcript_for_glossary_terms

        turns = [
            {"speaker": "Tyler", "time_str": "04:10.0", "start_seconds": 250.0, "text": "Total Gaghead move right there."},
            {"speaker": "Collin", "time_str": "08:20.0", "start_seconds": 500.0, "text": "Wait, that cutaway is a Pud."},
            {"speaker": "Jason", "time_str": "11:00.0", "start_seconds": 660.0, "text": "He's really mentating on that trivia."},
            {"speaker": "Tyler", "time_str": "15:00.0", "start_seconds": 900.0, "text": "That's a classic Hat on a Hat."},
            {"speaker": "Collin", "time_str": "20:00.0", "start_seconds": 1200.0, "text": "Are we spoonin' on this score?"},
        ]
        hits = scan_transcript_for_glossary_terms(turns, "s02e11")
        hit_ids = {h["id"] for h in hits}
        self.assertIn("gagger", hit_ids)
        self.assertIn("dud-or-stud", hit_ids)
        self.assertIn("mentat-moment", hit_ids)
        self.assertIn("hat-on-a-hat", hit_ids)
        self.assertIn("are-we-spoonin", hit_ids)

    def test_glossary_manager_sync_upsert_humanize_and_suggest(self):
        import json
        from pathlib import Path
        from unittest.mock import patch
        from pipeline.glossary_manager import (
            apply_episode_references_to_glossary,
            upsert_glossary_entry,
            humanize_glossary_definition,
            suggest_new_glossary_terms,
        )

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            g_path = tmp_path / "glossary-data.json"
            sample_doc = {
                "categories": [
                    {"id": "frameworks", "name": "Critical & Comedic Frameworks", "shortName": "Frameworks", "emoji": "🎭"},
                    {"id": "personas", "name": "Host Personas, Inside Jokes & Production Slang", "shortName": "Host Lore", "emoji": "🎙️"},
                ],
                "entries": [
                    {
                        "id": "gagger",
                        "term": "Gagger",
                        "aka": "Gaghead",
                        "category": "Critical & Comedic Frameworks",
                        "definition": "A listener who wants fast jokes.",
                        "origin": {"season": 1, "episode": 7},
                        "references": [{"season": 1, "episode": 7}],
                    }
                ],
            }
            g_path.write_text(json.dumps(sample_doc, indent=2), encoding="utf-8")

            # Test-ID guard refuses live writes
            with self.assertRaises(ValueError):
                apply_episode_references_to_glossary("s02e99", [{"id": "gagger"}], glossary_path=g_path, dry_run=False)

            # Dry run leaves file untouched
            dry_res = apply_episode_references_to_glossary(
                "s02e11",
                [{"id": "gagger", "timestamp": "07:26", "note": "gagger gold"}],
                glossary_path=g_path,
                dry_run=True,
            )
            self.assertEqual(dry_res["added"], ["gagger"])
            self.assertEqual(len(json.loads(g_path.read_text(encoding="utf-8"))["entries"][0]["references"]), 1)

            # Live sync writes ref and refreshes hits file
            ep_dir = tmp_path / "ep_s02e11"
            chunks_dir = ep_dir / "chunks"
            chunks_dir.mkdir(parents=True, exist_ok=True)
            (chunks_dir / "s02e11chunk_1.txt").write_text("Jason (01:00.0)\nLet's call that a Two-Reel Review.\n", encoding="utf-8")
            (ep_dir / "glossary_hits.json").write_text(
                json.dumps([{"id": "gagger", "term": "Gagger", "already_referenced_for_episode": False}]),
                encoding="utf-8",
            )

            with patch("pipeline.glossary_manager.get_episodes_dir", return_value=ep_dir):
                live_res = apply_episode_references_to_glossary(
                    "s02e11",
                    [{"id": "gagger", "timestamp": "07:26", "note": "gagger gold"}],
                    glossary_path=g_path,
                    dry_run=False,
                )
                self.assertEqual(live_res["added"], ["gagger"])
                # Duplicate call skips
                dup_res = apply_episode_references_to_glossary(
                    "s02e11",
                    [{"id": "gagger", "timestamp": "07:26", "note": "gagger gold"}],
                    glossary_path=g_path,
                    dry_run=False,
                )
                self.assertEqual(dup_res["skipped"], ["gagger"])

                refreshed_hits = json.loads((ep_dir / "glossary_hits.json").read_text(encoding="utf-8"))
                self.assertTrue(refreshed_hits[0]["already_referenced_for_episode"])

            # Upsert rejects em dash and duplicate ID
            with self.assertRaises(ValueError):
                upsert_glossary_entry(
                    {
                        "id": "two-reel-review",
                        "term": "Two-Reel Review",
                        "category": "Host Personas, Inside Jokes & Production Slang",
                        "definition": "A joke — that is too fancy.",
                    },
                    glossary_path=g_path,
                    dry_run=False,
                )
            with self.assertRaises(ValueError):
                upsert_glossary_entry(
                    {
                        "id": "gagger",
                        "term": "Gagger",
                        "category": "Critical & Comedic Frameworks",
                        "definition": "Duplicate ID test.",
                    },
                    glossary_path=g_path,
                    dry_run=False,
                )

            # Upsert accepts clean entry
            added_res = upsert_glossary_entry(
                {
                    "term": "Two-Reel Review",
                    "category": "Host Personas, Inside Jokes & Production Slang",
                    "definition": "Tyler's coworker who only watches two Instagram reels before judging a bit.",
                    "origin": {"season": 2, "episode": 11, "timestamp": "01:00"},
                    "references": [{"season": 2, "episode": 11, "timestamp": "01:00"}],
                },
                glossary_path=g_path,
                dry_run=False,
            )
            self.assertEqual(added_res["action"], "added")
            self.assertEqual(added_res["entry"]["id"], "two-reel-review")

            # Humanize glossary definition parses 3-step response and normalizes punctuation
            fake_hum = """### First rewrite
A first pass — with an em dash.

### Tells that survived the first rewrite
- Em dash survived.

### Final rewrite
A plain definition with "straight quotes" - and no em dashes."""
            with patch("pipeline.glossary_manager.generate_text", return_value=fake_hum):
                h_res = humanize_glossary_definition(
                    term="Two-Reel Review",
                    draft_definition="An intricate framework.",
                    category="Host Personas, Inside Jokes & Production Slang",
                )
                self.assertEqual(h_res["definition"], 'A plain definition with "straight quotes" - and no em dashes.')
                self.assertIn("Em dash survived.", h_res["survived_tells"])

            # Suggest new glossary terms filters out existing IDs and runs humanizer
            fake_sug_json = json.dumps({
                "candidates": [
                    {
                        "term": "Gagger",
                        "category": "Critical & Comedic Frameworks",
                        "definition": "Duplicate that should be filtered out.",
                    },
                    {
                        "term": "Sheridan Loop",
                        "aka": "",
                        "category": "Host Personas, Inside Jokes & Production Slang",
                        "definition": "A bit the hosts repeat until it gets funny again.",
                        "timestamp": "12:00",
                        "note": "coined in studio",
                        "evidence_quote": "Committed to looping it.",
                    },
                ]
            })
            with patch("pipeline.glossary_manager.get_episodes_dir", return_value=ep_dir), \
                 patch("pipeline.glossary_manager.generate_text", side_effect=[fake_sug_json, fake_hum]):
                sug_res = suggest_new_glossary_terms("s02e11", run_humanizer=True, glossary_path=g_path)
                self.assertEqual(len(sug_res["suggestions"]), 1)
                self.assertEqual(sug_res["suggestions"][0]["id"], "sheridan-loop")
                self.assertTrue(sug_res["suggestions"][0]["humanized"])
                self.assertTrue((ep_dir / "glossary_suggestions.json").exists())


if __name__ == "__main__":
    unittest.main()
