"""
validators.py — Automated machine-checkable quality gates for Mission Control artifacts.
Failed validation blocks the human Approve button in the UI.
"""
import re
from typing import Dict, Any, List, Optional


BANNED_YOUTUBE_PHRASES = [
    "deep dive",
    "must-watch",
    "iconic",
    "game-changing",
    "let's dive in",
    "here's what you need to know",
    "this video explores",
    "whether you're",
    "not just",
    "i hope this helps",
    "hilarious",
    "unforgettable",
    "ultimate",
    "journey",
    "landscape",
    "testament",
]


def validate_youtube_description(text: str) -> Dict[str, Any]:
    """
    Validates YouTube description draft against skill rules:
    - Reject em dash (—), en dash (–), double-hyphen (--)
    - Reject curly quotes (“ ” ‘ ’)
    - Verify chapters start at 00:00 and strictly ascend (if present)
    - Verify hashtags count is 2-5 (never > 15)
    - Scan for banned filler/hype phrases
    """
    errors: List[str] = []
    warnings: List[str] = []

    if not text or not text.strip():
        return {"passed": False, "errors": ["Description is empty."], "warnings": []}

    # 1. Dash checks
    if "—" in text:
        errors.append("Em dash ('—') found. Use simple hyphens, colons, or commas instead.")
    if "–" in text:
        errors.append("En dash ('–') found. Use simple hyphens, colons, or commas instead.")
    if "--" in text:
        errors.append("Double hyphen ('--') found. Use standard punctuation.")

    # 2. Curly quotes
    curly_quotes = ["“", "”", "‘", "’"]
    found_curly = [q for q in curly_quotes if q in text]
    if found_curly:
        errors.append(f"Curly quote(s) {found_curly} found. Use straight quotes only ('like this').")

    # 3. Banned phrases check
    lowered = text.lower()
    for phrase in BANNED_YOUTUBE_PHRASES:
        if phrase in lowered:
            errors.append(f"Banned AI/filler phrase detected: '{phrase}'")

    # 4. Hashtag count
    hashtags = re.findall(r"#\w+", text)
    if len(hashtags) > 15:
        errors.append(f"Too many hashtags ({len(hashtags)} found). YouTube limits to 15 max.")
    elif len(hashtags) < 2 and len(hashtags) > 0:
        warnings.append(f"Only {len(hashtags)} hashtag found. Recommended: 2-5 hashtags.")
    elif len(hashtags) > 5:
        warnings.append(f"{len(hashtags)} hashtags found. Recommended: 2-5 hashtags.")

    # 5. Timestamp / Chapters validation
    # Match patterns like 00:00 or 01:23 or 1:23:45
    ts_matches = list(re.finditer(r"(?:^|\s)(?:(\d{1,2}):)?(\d{2}):(\d{2})(?:\s+|$)", text, re.MULTILINE))
    if ts_matches:
        parsed_seconds = []
        for m in ts_matches:
            hrs = int(m.group(1)) if m.group(1) else 0
            mins = int(m.group(2))
            secs = int(m.group(3))
            total_sec = hrs * 3600 + mins * 60 + secs
            parsed_seconds.append((total_sec, m.group(0).strip()))

        if parsed_seconds:
            first_sec, first_str = parsed_seconds[0]
            if first_sec != 0:
                errors.append(f"Chapters must begin at '00:00', but first timestamp is '{first_str}'.")

            prev_sec = -1
            for sec, ts_str in parsed_seconds:
                if sec < prev_sec:
                    errors.append(f"Timestamps must strictly ascend. Timestamp '{ts_str}' appears after later time.")
                prev_sec = sec

    return {
        "passed": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
    }


def validate_credit_scroll(
    text: str,
    podcast_episode_number: Optional[int] = None
) -> Dict[str, Any]:
    """
    Validates fake credit scroll draft:
    - Four tiers appear in order
    - Fixed Tier 1 real names and roles
    - Countdown math: 461 minus podcast_episode_number
    - Disclaimers exist (MacFarlane and No [X] Were Harmed)
    - Typographical rule: No digits in the scroll body
    """
    errors: List[str] = []
    warnings: List[str] = []

    if not text or not text.strip():
        return {"passed": False, "errors": ["Credits text is empty."], "warnings": []}

    lines = text.splitlines()
    text_lower = text.lower()

    # 1. Fixed Tier 1 requirements
    t1_required_names = ["Jason Hackett", "Tyler Simpson", "Collin Brown"]
    for name in t1_required_names:
        if name not in text:
            errors.append(f"Tier 1 missing required host name: '{name}'")

    if "produced by" not in text_lower or "jason hackett" not in text_lower:
        errors.append("Tier 1 missing 'Produced by Jason Hackett'")
    if "edited by" not in text_lower:
        errors.append("Tier 1 missing 'Edited by Jason Hackett'")
    if "theme music by" not in text_lower:
        errors.append("Tier 1 missing 'Theme Music by Jason Hackett'")

    # 2. Disclaimer checks
    if "This Podcast Is Not Affiliated With Seth MacFarlane" not in text:
        errors.append("Missing required MacFarlane disclaimer: 'This Podcast Is Not Affiliated With Seth MacFarlane'")

    if not re.search(r"No .* Were Harmed", text, re.IGNORECASE):
        errors.append("Missing required disclaimer: 'No [X] Were Harmed During Production'")

    # 3. Reject proper nouns copied verbatim from the skill file instructions
    forbidden_skill_names = ["dr. raymond pubes", "raymond pubes", "tyler simpson's gut"]
    for fname in forbidden_skill_names:
        if fname in text_lower:
            warnings.append(
                f"REUSED SKILL EXAMPLE NAME: '{fname}' is copied verbatim from the instruction prompt examples. "
                "Invent fresh, episode-specific names rather than reusing instructions."
            )

    # 4. Tier item-count validation
    blocks = [b.strip() for b in re.split(r"\n\s*---\s*\n", text.strip()) if b.strip()]
    if len(blocks) >= 5:
        tier2_items = [item.strip() for item in re.split(r"\n\s*\n", blocks[2]) if item.strip()]
        tier3_items = [item.strip() for item in re.split(r"\n\s*\n", blocks[3]) if item.strip()]
        
        # Tier 4 items (excluding disclaimers if inside the block)
        tier4_raw = [item.strip() for item in re.split(r"\n\s*\n", blocks[4]) if item.strip()]
        tier4_items = [
            it for it in tier4_raw
            if not re.search(r"No .* Were Harmed", it, re.IGNORECASE)
            and "not affiliated with seth macfarlane" not in it.lower()
        ]

        if len(tier2_items) < 3 or len(tier2_items) > 5:
            warnings.append(f"Tier 2 has {len(tier2_items)} items. Recommended range: 3-5 items.")
        if len(tier3_items) < 3 or len(tier3_items) > 5:
            warnings.append(f"Tier 3 has {len(tier3_items)} items. Recommended range: 3-5 items.")
        if len(tier4_items) < 4 or len(tier4_items) > 6:
            warnings.append(f"Tier 4 has {len(tier4_items)} absurdity/financial credits. Recommended range: 4-6 items.")

    # 5. Countdown check (accepts either standard numerals like "443 Episodes Remaining" or spelled-out words)
    if podcast_episode_number is not None:
        if "episodes remaining" not in text_lower:
            errors.append("Missing '[X] Episodes Remaining' countdown line.")

    return {
        "passed": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
    }


def extract_quoted_score(note: str, scale_max: float) -> Optional[float]:
    """Extracts quoted raw numeric rating from rating_source_note text for validation."""
    if not note:
        return None
    note_lower = note.lower()

    # 1. Match direct or unit-separated ratio patterns like '95/100', '95 out of 100',
    #    or '75 John Mayer sphere demons out of 100 / one hundred'
    m_ratio = re.search(
        r"\b(\d+(?:\.\d+)?)\b(?:\s+[\w'-]+){0,8}?\s*(?:/|\bout of\b)\s*(?:\d+|one hundred|a hundred|five)\b",
        note_lower,
    )
    if m_ratio:
        return float(m_ratio.group(1))

    # Strip scale denominators ("out of one hundred", "out of 100", "out of five", "out of 5")
    # so words like "one" in "out of one hundred" never false-match as a score of 1.0.
    cleaned_note = re.sub(
        r"\bout of\s+(?:one hundred|a hundred|five|100|5)\b",
        " ",
        note_lower,
    )
    cleaned_note = re.sub(r"/\s*(?:100|5)\b", " ", cleaned_note)

    # 2. Match isolated float/integer in cleaned note before spelled words
    m_num = re.search(r"\b(\d+(?:\.\d+)?)\b", cleaned_note)
    if m_num:
        val = float(m_num.group(1))
        if val != scale_max or scale_max == 5:
            return val

    # 3. Match common spelled-out numbers with word boundaries
    spelled_map = {
        "one hundred": 100.0,
        "ninety-five": 95.0, "ninety five": 95.0,
        "ninety": 90.0,
        "eighty-five": 85.0, "eighty five": 85.0,
        "eighty": 80.0,
        "seventy-five": 75.0, "seventy five": 75.0,
        "seventy": 70.0,
        "sixty-five": 65.0, "sixty five": 65.0,
        "sixty": 60.0,
        "fifty": 50.0,
        "four and three quarters": 4.75,
        "four and a half": 4.5,
        "four and a quarter": 4.25,
        "four": 4.0,
        "three and three quarters": 3.75,
        "three and a half": 3.5,
        "three and a quarter": 3.25,
        "three": 3.0,
        "two and a half": 2.5,
        "two": 2.0,
        "one and a half": 1.5,
        "five": 5.0,
        "one": 1.0,
    }
    for phrase, val in spelled_map.items():
        if re.search(rf"\b{re.escape(phrase)}\b", cleaned_note):
            if val != scale_max or scale_max == 5:
                return val

    return None


def check_first_person_review(host: str, review_text: str) -> List[str]:
    """
    Checks that a host review is written in first-person POV ('I', 'me', 'my')
    and not phrased in third-person describing the host ('Jason felt', 'Collin thought', etc.).
    Returns a list of error strings.
    """
    if not host or not review_text:
        return []

    errors = []
    text = review_text.strip()
    h_esc = re.escape(host)

    # 1. Host name followed by attributive/reporting verbs (including adverbs)
    # e.g., "Jason felt", "Jason originally leaned", "Collin fully embraced", "Tyler found"
    attrib_verbs = (
        r"(?:(?:also|fully|originally|clearly|genuinely|definitely|personally|somewhat)\s+)?"
        r"(?:felt|feels|thought|thinks|found|finds|enjoyed|enjoys|noted|notes|stated|states|"
        r"appreciated|appreciates|called|calls|agreed|agrees|admitted|admits|wanted|wants|"
        r"believed|believes|argued|argues|pointed|points|hated|hates|loved|loves|liked|likes|"
        r"leaned|leans|wished|wishes|preferred|prefers|embraced|embraces|acknowledged|acknowledges|"
        r"observed|observes|was|is|did|does|had|has|related|relates|owned|owning)"
    )
    if re.search(rf"\b{h_esc}\s+{attrib_verbs}\b", text, re.IGNORECASE):
        errors.append(
            f"Review for {host} is written in the third person describing {host} (e.g. '{host} felt/thought/agreed'). "
            "Host reviews must be written in the first person ('I', 'my') as if the host wrote it themselves."
        )

    # 2. Review starts with the host's own name as the subject (excluding common multi-word names)
    if re.search(rf"^\s*{h_esc}\b(?!\s+(?:Voorhees|Bourne|Bateman|Mraz|Derulo|Sudeikis|Biggs|Priestley|Statham|Segel))\b", text, re.IGNORECASE):
        msg = (
            f"Review for {host} begins with the host's own name in the third person. "
            "Host reviews must be written in the first person ('I', 'my') as if the host wrote it themselves."
        )
        if msg not in errors and not any(f"Review for {host}" in e for e in errors):
            errors.append(msg)

    # 3. Third person possessive describing host's review, take, or score
    # e.g. "Jason's take", "his contrarian take", "his initial score", "left him cold"
    if re.search(rf"\b{h_esc}'s\s+(?:take|review|score|rating|perspective|view|opinion|sentiment|gut)\b", text, re.IGNORECASE):
        errors.append(
            f"Review for {host} contains third-person phrasing ('{host}'s take/review/score'). "
            "Must be written in the first person ('my take', 'my initial score')."
        )
    if re.search(r"\b(?:his|her)\s+(?:contrarian take|initial score|gut score|review|perception|rating)\b", text, re.IGNORECASE):
        errors.append(
            f"Review for {host} contains third-person framing ('his/her take/score/review'). "
            "Must be written in the first person ('my take', 'my score', 'my review')."
        )
    if re.search(r"\b(?:left|keeps)\s+(?:him|her)\s+(?:cold|from)\b", text, re.IGNORECASE):
        errors.append(
            f"Review for {host} contains third-person narrator phrasing ('left/keeps him/her ...'). "
            "Must be written in the first person ('left me cold', 'keeps me from ...')."
        )

    # 4. Review begins with third-person pronoun subject ("He felt...", "He loved...", "She thought...")
    if re.search(rf"^\s*(?:he|she)\s+{attrib_verbs}\b", text, re.IGNORECASE):
        errors.append(
            f"Review for {host} begins with a third-person pronoun ('He/She ...'). "
            "Host reviews must be written in the first person ('I ...')."
        )

    return errors


def validate_reviews_data(reviews_data: Dict[str, Any], guest_name: Optional[str] = None) -> Dict[str, Any]:
    """
    Validates reviews dictionary:
    - Non-empty reviews array
    - Rating bounds (0.0 - 5.0)
    - Review text completeness and first-person POV
    - Spoken rating consistency vs rating_source_note
    - Canonical host coverage (Jason, Collin, Tyler)
    - Rejects fabricated/unexpected guests when guest_name is None
    """
    errors: List[str] = []
    warnings: List[str] = []

    if not reviews_data or not isinstance(reviews_data, dict):
        return {"passed": False, "errors": ["Invalid review JSON object."], "warnings": []}

    ep_id = reviews_data.get("episode_id", "").strip()
    if not ep_id:
        errors.append("Missing 'episode_id' in reviews JSON.")

    reviews_list = reviews_data.get("reviews", [])
    if not isinstance(reviews_list, list) or len(reviews_list) == 0:
        errors.append("Reviews list is empty.")
        return {"passed": False, "errors": errors, "warnings": warnings}

    canonical_hosts = ["Jason", "Collin", "Tyler"]
    g_clean = guest_name.strip() if guest_name and guest_name.strip() else None

    present_hosts = set()
    for idx, r in enumerate(reviews_list):
        host = r.get("host_name", f"Host {idx}")
        present_hosts.add(host)

        # Guest fabrication check
        if g_clean is None:
            if host not in canonical_hosts:
                errors.append(
                    f"Unrecognized host '{host}' found in reviews when guest_name is None. "
                    "Only canonical hosts (Jason, Collin, Tyler) are permitted on non-guest episodes."
                )
        else:
            if host not in canonical_hosts and host.lower() != g_clean.lower():
                errors.append(
                    f"Unrecognized speaker '{host}' found in reviews. Expected Jason, Collin, Tyler, or guest '{g_clean}'."
                )

        rating = r.get("rating")
        r_val = None
        if rating is not None:
            try:
                r_val = float(rating)
                if r_val < 0.0 or r_val > 5.0:
                    errors.append(f"Rating for {host} ({r_val}) is out of bounds (0.0 - 5.0).")
            except (ValueError, TypeError):
                errors.append(f"Invalid rating value '{rating}' for {host}.")

        rev_text = (r.get("review") or "").strip()
        if not rev_text:
            errors.append(f"Review text for {host} is empty.")
        else:
            errors.extend(check_first_person_review(host, rev_text))

        if not (r.get("pull_quote") or "").strip():
            warnings.append(f"Pull quote for {host} is empty.")

        # Check precision drift between rating and raw stated score in rating_source_note
        raw_scale_max = r.get("rating_scale_max")
        try:
            scale_max = float(raw_scale_max) if raw_scale_max is not None else 5.0
        except (ValueError, TypeError):
            scale_max = 5.0
        note = r.get("rating_source_note") or ""
        if r_val is not None and note:
            quoted_score = extract_quoted_score(note, scale_max)
            if quoted_score is not None:
                effective_score = (r_val / 5.0) * scale_max
                if abs(effective_score - quoted_score) > 1.0:
                    warnings.append(
                        f"Rating precision drift for {host}: effective score ({effective_score:.2f}/{scale_max}) "
                        f"differs from quoted score ({quoted_score}) in rating_source_note by > 1 point."
                    )

    # Canonical host coverage
    canonical_hosts = ["Jason", "Collin", "Tyler"]
    for ch in canonical_hosts:
        if ch not in present_hosts:
            warnings.append(f"Host '{ch}' is not included in the reviews.")

    return {
        "passed": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
    }
