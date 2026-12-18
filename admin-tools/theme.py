"""
theme.py — Website-aligned Neo-Brutalist Retro Editorial theme for Streamlit Mission Control.
Mirrors the palette, halftone texture, hard offset shadows, and typography of familyguyguys.com (src/styles/main.css).
"""
import streamlit as st


def get_fgg_theme_css() -> str:
    """Returns the CSS string matching familyguyguys.com design tokens."""
    return """
    <style>
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400..900&family=Special+Elite&display=swap');

    :root {
        --font-display: 'Inter', 'Helvetica Neue', -apple-system, BlinkMacSystemFont, sans-serif;
        --font-accent: 'Special Elite', 'Courier New', monospace;
        --orange: #e8841a;
        --orange-dark: #7a2b0f;
        --teal: #1a6b6b;
        --teal-dark: #0f3f3f;
        --maroon: #5c1a1a;
        --amber: #aa6200;
        --sky-blue: #8ecfdb;
        --black: #1a1a1a;
        --off-white: #f5f4f0;
        --surface-card: #ffffff;
        --surface-muted: #eae7df;
        --pink: #e87dbf;
    }

    /* Halftone dot background texture matching main.css */
    .stApp {
        background-color: var(--off-white);
        background-image: radial-gradient(circle, rgba(26, 26, 26, 0.085) 1px, transparent 1px);
        background-size: 8px 8px;
        color: var(--black);
        font-family: var(--font-display);
    }

    /* Top header bar styling */
    header[data-testid="stHeader"] {
        background: rgba(245, 244, 240, 0.92);
        border-bottom: 2px solid var(--black);
    }

    /* Typography */
    h1, h2, h3, h4 {
        font-family: var(--font-display) !important;
        color: var(--black) !important;
        font-weight: 800 !important;
        letter-spacing: -0.01em;
    }

    /* Hero Banner */
    .fgg-hero-banner {
        background: linear-gradient(135deg, var(--teal-dark) 0%, var(--teal) 100%);
        color: var(--off-white);
        border: 2px solid var(--black);
        border-radius: 10px;
        box-shadow: 4px 4px 0px var(--black);
        padding: 1.1rem 1.5rem;
        margin-bottom: 1.2rem;
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 1rem;
    }
    .fgg-hero-banner .fgg-badge {
        font-family: var(--font-accent);
        background: var(--orange);
        color: #fff;
        border: 2px solid var(--black);
        padding: 0.25rem 0.7rem;
        border-radius: 999px;
        font-size: 0.78rem;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        box-shadow: 2px 2px 0px var(--black);
    }
    .fgg-hero-title {
        font-size: 1.55rem;
        font-weight: 900;
        color: var(--off-white) !important;
        margin: 0;
        letter-spacing: 0.02em;
        text-transform: uppercase;
    }
    .fgg-hero-sub {
        font-size: 0.9rem;
        color: var(--sky-blue);
        margin: 0.15rem 0 0 0;
    }

    /* Tabs styled like website nav links */
    div[data-testid="stTabs"] button[role="tab"] {
        font-family: var(--font-display) !important;
        font-weight: 700 !important;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        font-size: 0.82rem !important;
        padding: 0.5rem 1rem !important;
        border: 2px solid var(--black) !important;
        border-radius: 6px !important;
        background: var(--surface-card) !important;
        color: var(--black) !important;
        margin-right: 0.4rem !important;
        box-shadow: 2px 2px 0px var(--black);
        transition: all 0.12s ease;
    }
    div[data-testid="stTabs"] button[role="tab"]:hover {
        border-color: var(--orange) !important;
        color: var(--orange-dark) !important;
        transform: translate(-1px, -1px);
        box-shadow: 3px 3px 0px var(--black);
    }
    div[data-testid="stTabs"] button[role="tab"][aria-selected="true"] {
        background: var(--black) !important;
        color: var(--off-white) !important;
        box-shadow: 2px 2px 0px var(--orange);
    }

    /* Expanders styled as Neo-Brutalist editorial cards */
    div[data-testid="stExpander"] {
        background: var(--surface-card) !important;
        border: 2px solid var(--black) !important;
        border-radius: 8px !important;
        box-shadow: 3px 3px 0px var(--black) !important;
        margin-bottom: 0.75rem !important;
        overflow: hidden;
    }
    div[data-testid="stExpander"] details summary {
        background: var(--surface-muted) !important;
        border-bottom: 1px solid rgba(26, 26, 26, 0.15);
        font-weight: 700 !important;
        padding: 0.65rem 1rem !important;
    }
    div[data-testid="stExpander"] details[open] summary {
        background: var(--sky-blue) !important;
        color: var(--black) !important;
        border-bottom: 2px solid var(--black) !important;
    }

    /* Buttons matching .nav-listen-btn and website CTAs */
    div.stButton > button, div.stDownloadButton > button {
        font-family: var(--font-display) !important;
        font-weight: 700 !important;
        letter-spacing: 0.04em;
        border: 2px solid var(--black) !important;
        border-radius: 8px !important;
        background: var(--surface-card) !important;
        color: var(--black) !important;
        box-shadow: 2px 2px 0px var(--black) !important;
        transition: all 0.12s ease !important;
    }
    div.stButton > button:hover, div.stDownloadButton > button:hover {
        border-color: var(--orange-dark) !important;
        background: #fff6ec !important;
        transform: translate(-1px, -1px);
        box-shadow: 3px 3px 0px var(--black) !important;
    }
    div.stButton > button[kind="primary"] {
        background: var(--orange) !important;
        color: #ffffff !important;
        border: 2px solid var(--black) !important;
        border-radius: 999px !important;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        box-shadow: 3px 3px 0px var(--black) !important;
    }
    div.stButton > button[kind="primary"]:hover {
        background: var(--orange-dark) !important;
        color: #ffffff !important;
    }

    /* Inputs, TextAreas, Selectboxes */
    div[data-baseweb="input"] > div,
    div[data-baseweb="textarea"] > div,
    div[data-baseweb="select"] > div {
        background-color: #ffffff !important;
        border: 2px solid var(--black) !important;
        border-radius: 6px !important;
    }

    /* Step Status Badge Cards */
    .fgg-step-card {
        border: 2px solid var(--black);
        border-radius: 8px;
        padding: 0.5rem 0.45rem;
        text-align: center;
        box-shadow: 2px 2px 0px var(--black);
        margin-bottom: 0.5rem;
        font-size: 0.76rem;
        line-height: 1.25;
        background: #ffffff;
    }
    .fgg-step-card .step-title {
        font-weight: 800;
        text-transform: uppercase;
        letter-spacing: 0.03em;
        display: block;
        margin-bottom: 0.2rem;
    }
    .fgg-step-card.status-done {
        background: #d8f3dc;
        border-color: var(--teal-dark);
        color: var(--teal-dark);
    }
    .fgg-step-card.status-running {
        background: #fff3cd;
        border-color: var(--amber);
        color: #663c00;
    }
    .fgg-step-card.status-error {
        background: #f8d7da;
        border-color: var(--maroon);
        color: var(--maroon);
    }
    .fgg-step-card.status-pending {
        background: var(--surface-muted);
        color: #4a4a4a;
    }

    /* File existence & glossary pills */
    .fgg-file-pill {
        display: inline-block;
        font-size: 0.78rem;
        font-weight: 700;
        padding: 0.2rem 0.6rem;
        border-radius: 6px;
        border: 1.5px solid var(--black);
        margin-top: 0.15rem;
        margin-bottom: 0.4rem;
        box-shadow: 1.5px 1.5px 0px var(--black);
    }
    .fgg-file-pill.ok {
        background: #d8f3dc;
        color: var(--teal-dark);
    }
    .fgg-file-pill.warn {
        background: #fff3cd;
        color: #663c00;
    }
    .fgg-file-pill.missing {
        background: #fde2e4;
        color: var(--maroon);
    }
    </style>
    """


def apply_fgg_theme() -> None:
    """Injects the familyguyguys.com CSS and hero banner into the active Streamlit page."""
    st.markdown(get_fgg_theme_css(), unsafe_allow_html=True)
