"""
test_llm_client.py — Unit tests for LLM client helpers (e.g., _extract_json).
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))

from llm_client import _extract_json


class TestExtractJson(unittest.TestCase):
    """Unit tests for _extract_json helper function."""

    def test_plain_json_object(self):
        """Test parsing valid plain JSON string without markdown fences."""
        raw = '{"name": "Family Guy", "episodes": 400, "active": true}'
        expected = {"name": "Family Guy", "episodes": 400, "active": True}
        self.assertEqual(_extract_json(raw), expected)

    def test_json_in_markdown_code_fence(self):
        """Test parsing JSON inside ```json ... ``` markdown code block."""
        raw = """```json
{
    "title": "Death Has a Shadow",
    "season": 1
}
```"""
        expected = {"title": "Death Has a Shadow", "season": 1}
        self.assertEqual(_extract_json(raw), expected)

    def test_json_in_plain_markdown_fence(self):
        """Test parsing JSON inside ``` ... ``` markdown block without 'json' tag."""
        raw = """```
{
    "status": "success",
    "data": [1, 2, 3]
}
```"""
        expected = {"status": "success", "data": [1, 2, 3]}
        self.assertEqual(_extract_json(raw), expected)

    def test_json_in_uppercase_markdown_fence(self):
        """Test parsing JSON inside ```JSON ... ``` markdown code block (case-insensitive)."""
        raw = """```JSON
{
    "result": "ok"
}
```"""
        expected = {"result": "ok"}
        self.assertEqual(_extract_json(raw), expected)

    def test_json_with_surrounding_text_and_fence(self):
        """Test extracting JSON block when LLM adds explanatory text before/after fence."""
        raw = """Here is the JSON you requested:

```json
{
    "id": "s01e01",
    "summary": "Peter loses his job."
}
```

Hope this helps!"""
        expected = {"id": "s01e01", "summary": "Peter loses his job."}
        self.assertEqual(_extract_json(raw), expected)

    def test_json_with_whitespace_and_newlines(self):
        """Test parsing JSON with whitespace/newlines around fences."""
        raw = "   \n\n```json\n  {\"key\": \"value\"}  \n```\n\n   "
        expected = {"key": "value"}
        self.assertEqual(_extract_json(raw), expected)

    def test_invalid_json_raises_value_error(self):
        """Test that malformed JSON raises ValueError with custom snippet message."""
        raw = "```json\n{invalid_json: true}\n```"
        with self.assertRaises(ValueError) as ctx:
            _extract_json(raw)
        err_msg = str(ctx.exception)
        self.assertIn("Failed to parse JSON from LLM output", err_msg)
        self.assertIn("Snippet:", err_msg)
        self.assertIn("invalid_json", err_msg)

    def test_non_json_text_raises_value_error(self):
        """Test that plain non-JSON text raises ValueError."""
        raw = "I cannot generate JSON for this request."
        with self.assertRaises(ValueError) as ctx:
            _extract_json(raw)
        self.assertIn("Failed to parse JSON from LLM output", str(ctx.exception))

    def test_empty_json_object(self):
        """Test parsing empty JSON object."""
        self.assertEqual(_extract_json("{}"), {})
        self.assertEqual(_extract_json("```json\n{}\n```"), {})


class TestGenerateTextConfig(unittest.TestCase):
    """Unit tests for generate_text forwarding system_instruction, temperature, and thinking_level."""

    def test_gemini_forwards_system_instruction_temperature_and_thinking_level(self):
        from unittest.mock import MagicMock, patch
        from google.genai import types
        from llm_client import generate_text

        captured = {}
        mock_client = MagicMock()

        def fake_generate_content(**kwargs):
            captured.update(kwargs)
            resp = MagicMock()
            resp.text = "Humanized output"
            return resp

        mock_client.models.generate_content.side_effect = fake_generate_content

        with patch("google.genai.Client", return_value=mock_client):
            out = generate_text(
                "Rewrite this",
                max_tokens=4096,
                provider="gemini",
                model="gemini-4-hydrogen",
                temperature=0.8,
                system_instruction="Follow humanizer skill",
                thinking_level="high",
            )

        self.assertEqual(out, "Humanized output")
        cfg = captured["config"]
        self.assertEqual(cfg.system_instruction, "Follow humanizer skill")
        self.assertAlmostEqual(cfg.temperature, 0.8)
        self.assertEqual(cfg.max_output_tokens, 16384)
        self.assertIsNotNone(cfg.thinking_config)
        self.assertEqual(cfg.thinking_config.thinking_level, types.ThinkingLevel.HIGH)

    def test_gemini_retries_without_thinking_config_if_unsupported(self):
        from unittest.mock import MagicMock, patch
        from llm_client import generate_text

        calls = []
        mock_client = MagicMock()

        def fake_generate_content(**kwargs):
            calls.append(kwargs["config"])
            if len(calls) == 1:
                raise RuntimeError("Thinking is not supported on this model")
            resp = MagicMock()
            resp.text = "Fallback success"
            return resp

        mock_client.models.generate_content.side_effect = fake_generate_content

        with patch("google.genai.Client", return_value=mock_client):
            out = generate_text(
                "Hello",
                provider="gemini",
                model="gemini-legacy",
                thinking_level="high",
            )

        self.assertEqual(out, "Fallback success")
        self.assertEqual(len(calls), 2)
        self.assertIsNotNone(calls[0].thinking_config)
        self.assertIsNone(calls[1].thinking_config)


if __name__ == "__main__":
    unittest.main()
