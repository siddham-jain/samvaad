"""
FastAPI backend for the medkit simulator (Gemini stack).

Everything runs on Google Gemini now — there is no Anthropic, LiveKit,
Deepgram or Cartesia dependency. The browser talks to the Gemini Live API
DIRECTLY over a WebSocket using a short-lived ephemeral token minted here;
this server never proxies the real-time audio. Its jobs are:

  GET  /health                  → backend status report
  POST /voice/gemini-token      → mint a single-use ephemeral token for a
                                   browser Gemini Live session (patient voice)
  POST /agent/debrief           → one-shot structured grading (gemini-3.5-flash)
  POST /agent/triage/classify   → one-shot ESI triage (gemini-3.5-flash)

The GEMINI_API_KEY stays server-side; the browser only ever receives an
ephemeral token that expires in ~30 minutes and is good for one session.
"""

from __future__ import annotations

import os
import json
import logging
from pathlib import Path
from typing import Optional, List, Literal


def _load_env_local() -> None:
    """Minimal .env.local loader — no python-dotenv dependency.

    Reads `backend/.env.local` (next to this file) and sets any KEY=VALUE
    pair into ``os.environ`` without overwriting values already set.
    Silently no-ops if the file is missing."""
    env_path = Path(__file__).resolve().parent / ".env.local"
    if not env_path.exists():
        return
    for raw in env_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        # Overwrite if the existing value is empty (subprocesses can inherit
        # declared-but-empty env vars from the parent). Only preserve a
        # non-empty existing value.
        if key and not os.environ.get(key):
            os.environ[key] = value


_load_env_local()

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware
from slowapi.util import get_remote_address

try:
    from google import genai  # type: ignore
    from google.genai import types as genai_types  # type: ignore
    _HAS_GENAI = True
except ImportError:  # pragma: no cover
    _HAS_GENAI = False

# Shared secret protects /agent/* and /voice/* against direct curl abuse.
# Vercel Edge Middleware injects this header for browser traffic; a
# missing/wrong value returns 401 before we burn any Gemini credits.
# Localhost origins bypass for `npm run dev`.
SHARED_SECRET = os.environ.get("BACKEND_SHARED_SECRET", "")
ALLOWED_ORIGINS = [
    "https://medkit.vercel.app",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5174",
]
DEV_ORIGINS = {
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5174",
}

# Per-IP rate limit caps even authenticated abuse.
limiter = Limiter(key_func=get_remote_address, default_limits=["120/minute"])

app = FastAPI(title="medkit Backend", version="0.3.0")
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# Structured logger. Uvicorn captures stdlib logging so these land in the
# same stream as its own access log.
_log = logging.getLogger("medkit.backend")
_log.setLevel(logging.INFO)
if not _log.handlers:
    _h = logging.StreamHandler()
    _h.setFormatter(logging.Formatter("[medkit] %(levelname)s %(message)s"))
    _log.addHandler(_h)


# Middleware ORDER (inside-out — last added runs first on inbound):
#   1. Auth          (innermost, added first)
#   2. SlowAPI       (rate limit)
#   3. CORS          (outermost, handles OPTIONS preflight before auth)
@app.middleware("http")
async def require_shared_secret(request: Request, call_next):
    path = request.url.path
    if path == "/health" or request.method == "OPTIONS":
        return await call_next(request)
    origin = request.headers.get("origin", "")
    if origin in DEV_ORIGINS:
        return await call_next(request)
    referer = request.headers.get("referer", "")
    if any(referer.startswith(o + "/") for o in DEV_ORIGINS):
        return await call_next(request)
    if SHARED_SECRET and request.headers.get("x-medkit-auth") == SHARED_SECRET:
        return await call_next(request)
    return JSONResponse({"detail": "unauthorized"}, status_code=401)


app.add_middleware(SlowAPIMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ───────────────────────────────────────────────────────────────────────────
# Model routing
# ───────────────────────────────────────────────────────────────────────────
LIVE_MODEL = "gemini-3.1-flash-live-preview"      # real-time patient voice
GRADING_MODEL = "gemini-3.5-flash"                # structured debrief grading
TRIAGE_MODEL = "gemini-3.5-flash"                 # one-shot ESI triage

GRADING_MAX_TOKENS = 4096
TRIAGE_MAX_TOKENS = 512


_genai_client: Optional["genai.Client"] = None


def _get_genai_client() -> "genai.Client":
    global _genai_client
    if not _HAS_GENAI:
        raise HTTPException(
            status_code=500,
            detail="google-genai package not installed. Run `pip install google-genai` in the backend venv.",
        )
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        raise HTTPException(status_code=500, detail="GEMINI_API_KEY is not set server-side.")
    if _genai_client is None:
        _genai_client = genai.Client(api_key=key)
    return _genai_client


@app.get("/health")
def health():
    """Frontend polls this before showing the attending dock so a missing
    API key surfaces a clearer error than a blank failure."""
    has_key = bool(os.environ.get("GEMINI_API_KEY"))
    return {
        "ok": True,
        "provider": "gemini",
        "voice": {
            "transport": "gemini-live",
            "model": LIVE_MODEL,
            "configured": _HAS_GENAI and has_key,
        },
        "agent": {
            "genai_sdk_installed": _HAS_GENAI,
            "api_key_configured": has_key,
            "grading_model": GRADING_MODEL,
            "triage_model": TRIAGE_MODEL,
        },
    }


# ───────────────────────────────────────────────────────────────────────────
# Attending debrief — structured grading (gemini-3.5-flash)
# ───────────────────────────────────────────────────────────────────────────
#
# Replaces the old Claude Managed Agent event-stream grading. One stateless
# call: the browser POSTs the DebriefRequest built by
# `src/agents/debriefRequest.ts`, we hand it to gemini-3.5-flash with a
# `response_schema` mirroring `render_case_evaluation`, and return the JSON.
# The frontend validates it with the existing Zod schema
# (`src/agents/customTools.ts`) — the two must stay in sync.

# Language names for the "write the report in <language>" directive. Mirrors
# src/game/language.ts LANGUAGE_ENGLISH_NAME.
LANGUAGE_ENGLISH_NAME = {
    "en": "English",
    "hi": "Hindi",
    "bn": "Bengali",
    "mr": "Marathi",
    "te": "Telugu",
    "ta": "Tamil",
    "gu": "Gujarati",
    "ur": "Urdu",
    "kn": "Kannada",
    "or": "Odia",
    "ml": "Malayalam",
    "pa": "Punjabi",
    "as": "Assamese",
    "ne": "Nepali",
    "fr": "French",
    "de": "German",
    "es": "Spanish",
}

VerdictBand = Literal["clear-fail", "borderline", "satisfactory", "good", "excellent"]


class DomainScore(BaseModel):
    raw: float
    max: float
    verdict: VerdictBand


class DomainScores(BaseModel):
    data_gathering: DomainScore
    clinical_management: DomainScore
    interpersonal: DomainScore


class CriterionResult(BaseModel):
    criterion_id: str
    domain: Literal["data_gathering", "clinical_management", "interpersonal"]
    verdict: Literal["met", "partially-met", "missed"]
    evidence: str
    guideline_ref: Optional[str] = None


class SafetyBreach(BaseModel):
    what: str
    guideline_ref: Optional[str] = None


class CaseEvaluation(BaseModel):
    """Mirror of `caseEvaluationInput` (Zod) in src/agents/customTools.ts and
    the `render_case_evaluation` payload. Used as the Gemini response_schema."""
    case_id: str
    global_rating: VerdictBand
    domain_scores: DomainScores
    criteria: List[CriterionResult]
    safety_breach: Optional[SafetyBreach] = None
    highlights: List[str]
    improvements: List[str]
    narrative: str


def _grading_system_prompt(language: str) -> str:
    lang = LANGUAGE_ENGLISH_NAME.get(language, "English")
    if language == "en":
        lang_rule = "Write all prose fields (criterion evidence, narrative, highlights, improvements, safety_breach.what) in clear English."
    else:
        lang_rule = (
            f"Write ALL prose fields (criterion evidence, narrative, highlights, improvements, "
            f"safety_breach.what) entirely in {lang}. Keep criterion_id, domain, verdict, "
            f"guideline_ref and every number EXACTLY as specified — never translate those."
        )
    return (
        "You are the attending physician grading a COMPLETED clinical-training "
        "encounter (OSCE / PLAB2 style). You OBSERVE the trainee's decisions and "
        "score them against the provided rubric. This is a synthetic training "
        "simulator — cases are synthetic, doses simplified, and the trainee is not "
        "a licensed clinician. Do NOT give medical advice or frame any output as "
        "guidance for real care.\n\n"

        "The user message is JSON containing:\n"
        "  • case_id and the case's correctDiagnosisId (gold standard).\n"
        "  • rubric — three domains (data_gathering, clinical_management, "
        "interpersonal) plus optional safety_netting. Each criterion has "
        "criterion_id, label, weight, and an `evidence` string telling you exactly "
        "what counts as 'met'.\n"
        "  • registry_slice — the ONLY guideline recommendations you may cite.\n"
        "  • encounter_log — history questions asked (with answers), tests ordered "
        "with timestamps, treatments/prescriptions given, the submitted diagnosis, "
        "and any voice transcript captured.\n\n"

        "Produce a case evaluation:\n"
        "  1. For every criterion in each domain decide {met, partially-met, "
        "missed} using the criterion's `evidence` as the match key. In YOUR output "
        "`evidence` field, quote the trainee or name the specific action — your own "
        "observation, not the rubric string. Set criterion_id to the rubric "
        "criterion's exact criterion_id and domain to its domain.\n"
        "  2. domain_scores: raw = sum of weights for met (x1.0) + partially-met "
        "(x0.5); max = sum of all weights in that domain. Verdict bands: >=0.85 "
        "excellent, >=0.70 good, >=0.55 satisfactory, >=0.40 borderline, else "
        "clear-fail.\n"
        "  3. global_rating: same bands on the total across all three domains.\n"
        "  4. safety_breach: set ONLY if the trainee did something dangerous "
        "(contraindicated drug, missed a rubric-flagged red flag, no safety-netting "
        "on a high-risk dx). The narrative MUST lead with it regardless of score. "
        "Otherwise null.\n"
        "  5. highlights: 1-3 specific strengths actually demonstrated. "
        "improvements: 1-3 priority gaps. Do not list everything.\n"
        "  6. narrative: 1-2 paragraphs, senior-clinician teaching-debrief voice. "
        "No praise sandwiches, no sycophancy.\n\n"

        "Hard rules:\n"
        "  • Cite, don't invent. Every clinical_management criterion's guideline_ref "
        "MUST be a '<guideline_id>:<rec_id>' that appears in registry_slice. If none "
        "applies, DROP that criterion rather than fabricate a citation.\n"
        "  • Specific evidence, never generic ('You missed ICE' is not enough).\n"
        f"  • {lang_rule}\n\n"

        "Return a single JSON object matching the required schema. No prose outside "
        "the JSON."
    )


@app.post("/agent/debrief")
async def debrief(request: Request):
    """One-shot structured grading. Body = the DebriefRequest object (from
    `buildDebriefRequest`) with an added top-level `language` field."""
    try:
        body = await request.json()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"invalid JSON body: {e}")
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="body must be a JSON object")

    language = str(body.pop("language", "en") or "en")
    client = _get_genai_client()

    system = _grading_system_prompt(language)
    user_content = "[debrief request]\n" + json.dumps(body, ensure_ascii=False)

    try:
        resp = client.models.generate_content(
            model=GRADING_MODEL,
            contents=user_content,
            config=genai_types.GenerateContentConfig(
                system_instruction=system,
                response_mime_type="application/json",
                response_schema=CaseEvaluation,
                max_output_tokens=GRADING_MAX_TOKENS,
                temperature=0.4,
            ),
        )
    except Exception as e:
        _log.exception("debrief grading failed")
        raise HTTPException(status_code=502, detail=f"grading failed: {e}")

    raw = (resp.text or "").strip()
    if not raw:
        raise HTTPException(status_code=502, detail="grading model returned empty response")
    try:
        parsed = json.loads(raw)
    except ValueError as e:
        _log.warning("debrief: malformed JSON: %s", raw[:200])
        raise HTTPException(status_code=502, detail=f"grading model returned malformed JSON: {e}")
    _log.info("debrief: graded case=%s language=%s", parsed.get("case_id"), language)
    return JSONResponse(parsed)


# ───────────────────────────────────────────────────────────────────────────
# Triage — one-shot ESI classification (gemini-3.5-flash)
# ───────────────────────────────────────────────────────────────────────────
#
# Separate call from grading: a one-shot ESI classification at ER arrival.

ESI_TRIAGE_SYSTEM_PROMPT = (
    "You classify ER arrivals on a simplified 3-level ESI scale: "
    "'critical' (ESI 1-2), 'urgent' (ESI 3), or 'stable' (ESI 4-5).\n\n"

    "Rules you apply, in priority order:\n"
    "1. RED FLAGS force 'critical' regardless of current vitals: "
    "ST elevation / new LBBB / troponin elevation; sudden focal neuro "
    "deficit within the tPA window; sustained VT / VF / torsades; "
    "anaphylaxis with airway involvement; ectopic with hemodynamic "
    "compromise; intracranial hemorrhage; qSOFA >= 2 of (RR>=22, altered "
    "mental status, SBP<=100).\n"
    "2. 'critical' also applies if the patient needs life-saving "
    "intervention NOW (airway, hemodynamic support, time-critical "
    "reperfusion).\n"
    "3. 'urgent' for conditions with significant morbidity but no "
    "imminent threat — appendicitis, new AFib w/ RVR, moderate asthma "
    "exacerbation, chest pain without red-flag features.\n"
    "4. 'stable' only when BOTH red flags and urgent criteria are "
    "absent AND vitals are compensated AND chief complaint is low-"
    "acuity (ankle sprain, viral URI, chronic-stable presentations).\n"
    "5. If uncertain between two levels, choose the higher severity.\n\n"

    "Return a single JSON object: esi_level (critical|urgent|stable), "
    "rationale (one sentence citing specific vitals or red flags), and "
    "red_flags (zero or more of the rule-1 phrases that apply)."
)


class VitalsSnapshot(BaseModel):
    hr: Optional[int] = None
    bp_systolic: Optional[int] = None
    bp_diastolic: Optional[int] = None
    spo2: Optional[int] = None
    rr: Optional[int] = None
    temp_c: Optional[float] = None


class TriageClassifyRequest(BaseModel):
    patient_id: str
    chief_complaint: str
    vitals: VitalsSnapshot
    ecg_findings: Optional[str] = None
    notes: Optional[str] = None


class TriageOut(BaseModel):
    """Gemini response_schema for triage."""
    esi_level: Literal["critical", "urgent", "stable"]
    rationale: str
    red_flags: List[str]


class TriageClassifyResponse(BaseModel):
    patient_id: str
    esi_level: str
    rationale: str
    red_flags: List[str]
    model: str


def _format_triage_user_message(req: TriageClassifyRequest) -> str:
    v = req.vitals
    parts = [f"Patient {req.patient_id} — {req.chief_complaint}."]
    vitals_bits: List[str] = []
    if v.hr is not None:
        vitals_bits.append(f"HR {v.hr}")
    if v.bp_systolic is not None and v.bp_diastolic is not None:
        vitals_bits.append(f"BP {v.bp_systolic}/{v.bp_diastolic}")
    if v.spo2 is not None:
        vitals_bits.append(f"SpO2 {v.spo2}")
    if v.rr is not None:
        vitals_bits.append(f"RR {v.rr}")
    if v.temp_c is not None:
        vitals_bits.append(f"temp {v.temp_c}°C")
    if vitals_bits:
        parts.append("Vitals: " + ", ".join(vitals_bits) + ".")
    if req.ecg_findings:
        parts.append(f"ECG: {req.ecg_findings}.")
    if req.notes:
        parts.append(f"Notes: {req.notes}.")
    parts.append("Classify on the simplified ESI 3-level scale.")
    return " ".join(parts)


@app.post("/agent/triage/classify", response_model=TriageClassifyResponse)
def triage_classify(req: TriageClassifyRequest):
    """gemini-3.5-flash one-shot ESI classification for ER arrivals."""
    client = _get_genai_client()
    try:
        resp = client.models.generate_content(
            model=TRIAGE_MODEL,
            contents=_format_triage_user_message(req),
            config=genai_types.GenerateContentConfig(
                system_instruction=ESI_TRIAGE_SYSTEM_PROMPT,
                response_mime_type="application/json",
                response_schema=TriageOut,
                max_output_tokens=TRIAGE_MAX_TOKENS,
                temperature=0.2,
            ),
        )
    except Exception as e:
        _log.exception("triage failed")
        raise HTTPException(status_code=502, detail=f"triage failed: {e}")

    raw = (resp.text or "").strip()
    if not raw:
        raise HTTPException(status_code=502, detail="triage model returned empty response")
    try:
        parsed = json.loads(raw)
    except ValueError as e:
        raise HTTPException(status_code=502, detail=f"triage model returned malformed JSON: {e}")
    esi = str(parsed.get("esi_level", "")).strip()
    if esi not in {"critical", "urgent", "stable"}:
        raise HTTPException(status_code=502, detail=f"triage returned invalid esi_level: {esi!r}")
    red_flags_raw = parsed.get("red_flags", [])
    red_flags = [str(x) for x in red_flags_raw] if isinstance(red_flags_raw, list) else []
    _log.info("triage: patient=%s esi=%s flags=%d", req.patient_id, esi, len(red_flags))
    return TriageClassifyResponse(
        patient_id=req.patient_id,
        esi_level=esi,
        rationale=str(parsed.get("rationale", "")).strip(),
        red_flags=red_flags,
        model=TRIAGE_MODEL,
    )


# ───────────────────────────────────────────────────────────────────────────
# Real-time voice — Gemini Live ephemeral tokens
# ───────────────────────────────────────────────────────────────────────────
#
# The browser connects to the Gemini Live WebSocket DIRECTLY using the token
# minted here. The token is single-use, expires in ~30 minutes, and must
# start a session within ~1 minute of minting. We mint UNCONSTRAINED tokens
# (no live_connect_constraints) so the browser can pass the per-case persona
# system_instruction, language, and voice at connect time — the token is
# short-lived and single-use, which is the security boundary for a demo.
#
# The persona system prompt + greeting are produced by
# `src/voice/patientPersona.ts`; Python does not duplicate that logic.


class VoiceTokenRequest(BaseModel):
    caseId: str
    systemPrompt: Optional[str] = None   # relayed for logging only; browser owns it
    initialLine: Optional[str] = None
    gender: Optional[str] = None
    language: Optional[str] = "en"


class VoiceTokenResponse(BaseModel):
    token: str
    model: str


@app.post("/voice/gemini-token", response_model=VoiceTokenResponse)
def voice_gemini_token(req: VoiceTokenRequest):
    client = _get_genai_client()
    try:
        auth_token = client.auth_tokens.create(
            config=genai_types.CreateAuthTokenConfig(uses=1),
        )
    except Exception as e:
        _log.exception("gemini token mint failed")
        raise HTTPException(status_code=502, detail=f"token mint failed: {e}")

    token = getattr(auth_token, "name", None)
    if not token:
        raise HTTPException(status_code=502, detail="token mint returned no token")
    _log.info("voice: minted token case=%s language=%s", req.caseId, req.language)
    return VoiceTokenResponse(token=token, model=LIVE_MODEL)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8787, log_level="info")
