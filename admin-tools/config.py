"""Central config: loads server environment variables, exposes constants used across the admin pipeline."""
import os
import sys
from pathlib import Path
from dotenv import load_dotenv

# Load server-only environment: current directory .env or admin-tools/.env only
load_dotenv(Path(__file__).parent / ".env")

ENVIRONMENT = os.getenv("ENVIRONMENT", "development").lower()
LLM_PROVIDER = os.getenv("LLM_PROVIDER", "gemini").lower()

LLM_PROVIDERS = ["gemini", "omlx", "openai", "anthropic"]
LLM_THINKING_LEVEL = os.getenv("LLM_THINKING_LEVEL", "high").strip().lower()
LLM_THINKING_LEVELS = ["high", "medium", "low", "minimal", "default"]

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
_raw_gemini_model = os.getenv("GEMINI_MODEL", "gemini-4-argon").strip()
if not _raw_gemini_model or _raw_gemini_model in {
    "gemini-3.7-flash",
    "gemini-2.5-pro",
    "gemini-2.5-flash",
    "gemini-2.0-flash",
    "gemini-1.5-pro",
    "gemini-1.5-flash",
}:
    GEMINI_MODEL = "gemini-4-argon"
else:
    GEMINI_MODEL = _raw_gemini_model

# oMLX / Local OpenAI-compatible inference server (no key required on localhost)
OMLX_BASE_URL = os.getenv("OMLX_BASE_URL", "http://localhost:8000/v1").rstrip("/")
OMLX_API_KEY = os.getenv("OMLX_API_KEY", "").strip()
OMLX_MODEL = os.getenv("OMLX_MODEL", "mlx-community/Qwen2.5-7B-Instruct-4bit")

OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")
OPENAI_MODEL = os.getenv("OPENAI_MODEL", "gpt-4o")

ANTHROPIC_API_KEY = os.getenv("ANTHROPIC_API_KEY", "")
ANTHROPIC_MODEL = os.getenv("ANTHROPIC_MODEL", "claude-3-5-sonnet-20241022")

DEFAULT_PROVIDER_MODELS = {
    "gemini": GEMINI_MODEL,
    "omlx": OMLX_MODEL,
    "openai": OPENAI_MODEL,
    "anthropic": ANTHROPIC_MODEL,
}

# OMDb configuration (HTTPS enforced)
OMDB_API_KEY = os.getenv("OMDB_API_KEY", "")
OMDB_BASE_URL = "https://www.omdbapi.com/"
SHOW_TITLE = "Family Guy"

# Cloudinary configuration (for episode thumbnail uploads)
CLOUDINARY_CLOUD_NAME = os.getenv("CLOUDINARY_CLOUD_NAME", "").strip()
CLOUDINARY_API_KEY = os.getenv("CLOUDINARY_API_KEY", "").strip()
CLOUDINARY_API_SECRET = os.getenv("CLOUDINARY_API_SECRET", "").strip()

# Supabase Server Credentials (strict server-only, no fallback to client VITE_* or anon keys)
SUPABASE_URL = os.getenv("SUPABASE_URL", "").strip()
SUPABASE_SERVICE_KEY = (os.getenv("SUPABASE_SECRET_KEY", "").strip() or os.getenv("SUPABASE_SERVICE_KEY", "").strip())

def require_supabase_credentials():
    """Fail-closed assertion function before any Supabase write operation."""
    if not SUPABASE_URL or not SUPABASE_SERVICE_KEY:
        sys.stderr.write(
            "CRITICAL SECURITY ERROR: Missing required server credentials SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_KEY).\n"
            "Admin operations require dedicated server credentials in admin-tools/.env.\n"
            "Client VITE_* variables and anon keys are strictly forbidden for server operations.\n"
        )
        sys.exit(1)

# Cohost name -> UUID map (derived from Supabase database hosts schema)
COHOST_UUIDS = {
    "Jason": "01201e1a-dafd-424a-b596-ff9ece65f1aa",
    "Collin": "0a3dfd13-90b2-47db-b0af-2e0c0df21cff",
    "Tyler": "e08c8c4b-ecf5-427e-8890-fe9cef0a2c9a",
}

SKILL_FILE_PATH = os.path.join(os.path.dirname(__file__), "transcript_review_skill.md")

