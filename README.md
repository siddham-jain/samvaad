# Samvaad · संवाद

**A voice-first clinical training simulator where you are the doctor and the AI is the patient.**

You sit across from a patient in a 3D clinic and *talk* — in English, Hindi, Kannada, French, Spanish, or German. You take the history out loud, order labs and imaging, read the results, commit to a diagnosis, and prescribe. The patient talks back in real time over the **Gemini Live API** — they interrupt you, hesitate, wince in pain, answer in their own language. When you're done, an attending grades the whole encounter against published clinical guidelines and tells you exactly where you were sharp and where you slipped.

*Samvaad* (संवाद) means "dialogue." That's the whole idea: medicine is a conversation before it is a decision, and Samvaad lets you practise that conversation a hundred times before you have it with a real, frightened human being.

> Built for the **Google DeepMind Bangalore Hackathon** — Problem Statement 1, *Real-Time Multimodal Interaction*.
> Cases are clinically plausible but **synthetic**. Nothing here is medical advice, and the simulator makes no claim of clinical accuracy.

---

## The problem we're actually solving

India does not have a doctor-*shortage* problem so much as a doctor-*readiness* and *distribution* problem — and both hit hardest in exactly the places a fresh MBBS graduate gets posted.

**1. New doctors graduate under-practised, not under-taught.**
India adopted a Competency-Based Medical Education (CBME) curriculum precisely because the old model produced graduates strong on theory and weak on doing. But critical appraisals of the rollout note that undergraduates are *rarely required to perform independently, without supervision,* before internship — so the first time many trainees own a full patient encounter end-to-end is on a real patient. Clinical **reasoning** itself is acknowledged to be under-taught and under-studied in Indian undergraduate training. ([Critical appraisal of India's CBME curriculum, PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC6532388/) · [Clinical reasoning among Indian medical students, PMC](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC11456746/))

**2. The consultation happens across a language gap — and that gap is dangerous.**
This is the part that never shows up in a textbook exam. In a six-hospital study of Indian emergency departments, clinicians spoke an average of **3.75 languages** each, **71%** used a non-English language with colleagues most of the time, and **53%** reported *at least one incident in the past year where poor communication played a role.* India has **22 official languages and 122+ spoken languages** — a doctor trained and examined in English routinely has to run the actual consultation in Hindi, Kannada, or something else entirely, with no practice at doing so. ([Language diversity in Indian EDs, PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC8459521/))

**3. Where the newest doctors land is where the load is heaviest.**
India recently crossed the WHO 1:1,000 doctor-to-population benchmark *in aggregate* (~1:836 once you count 80% availability and AYUSH practitioners) — but the distribution is brutally uneven: roughly **1:2,363 in Uttar Pradesh** versus **1:353 in Goa.** The new graduate posted to an underserved district faces high volume, thin supervision, and multilingual patients on day one. ([Govt statement on doctor-patient ratio](https://www.business-standard.com/article/pti-stories/doctor-patient-ratio-in-india-less-than-who-prescribed-norm-of-1-1000-govt-119111901421_1.html) · [State-wise distribution, 2024](https://www.edufever.com/doctor-patient-ratio-india-who-target-south-india-leads-rural-gaps/))

**4. The proven fix — simulation with standardised patients — barely scales.**
OSCE-style practice with trained standardised patients demonstrably works: simulation-based medical education significantly improves clinical skills and confidence, reduces errors, and its gains **transfer to real patient encounters** — with doctor–patient *communication* among the most improved dimensions. The catch is that it's expensive, needs physical rooms and paid actors, is scheduled a handful of times a year, and is almost never available in the regional languages a patient will actually speak. ([Simulation-based medical teaching and learning, PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC3195067/) · [Impact of simulation-based training: a review, 2024](https://journals.lww.com/md-journal/fulltext/2024/07050/the_impact_of_simulation_based_training_in_medical.22.aspx) · [SBME under CBME in India, PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC12294687/))

**Samvaad takes the one intervention that's proven to work and makes it on-demand, unlimited, and multilingual — in the browser.** A trainee can run a patient encounter at midnight, in Kannada, ten times in a row, and get guideline-cited feedback each time — with no room to book and no actor to pay.

---

## Why this needs the Live API (and wouldn't work as a chatbox)

Problem Statement 1 sets a hard bar: build *around* real-time multimodal interaction, not a screen with a voice layer stapled on. Samvaad is unusable as a text box, by design:

- **Interruption is the skill being trained.** A real patient talks over you, trails off, gets anxious. Samvaad uses the Live API's native barge-in — start speaking and the patient's audio flushes instantly (`serverContent.interrupted` → `flushPlayback()`). Learning *when* to let a patient finish is half of history-taking.
- **The language lives in the voice, not a translate button.** The chosen language is baked into the patient persona; the patient greets, answers, and emotes entirely in Hindi / Kannada / etc. as one continuous native-audio session — STT, dialogue, and TTS in a single Gemini Live socket, not a cascade.
- **Timing and tone carry information.** Live transcription of both sides drives on-screen subtitles and a lip-synced 3D face; a lightweight emotion pass tints the patient's expression (pain / fear / relief / confused). None of this survives being typed.
- **It's continuous, not turn-based.** The mic is always open at 16 kHz; the patient's 24 kHz audio streams back on a scheduled playback queue. There is no "send" button.

---

## What a session looks like

1. **Pick a clinic and a language.** 24 specialties (cardiology, neurology, dermatology, OB-GYN, psychiatry, …) or a mixed "all specialties" queue; six languages.
2. **Read the brief.** Chief complaint and vitals for the patient waiting in the room.
3. **Talk to the patient** in the 3D clinic. Take the history by voice — SOCRATES the pain, get the ICE (ideas/concerns/expectations), whatever your framework is.
4. **Work the case** in the exam overlay: order tests (labs / imaging / bedside), read the results and radiology images, then commit to a diagnosis and write prescriptions.
5. **Get graded.** An attending scores the encounter across three OSCE domains — *data gathering*, *clinical management*, *interpersonal* — with per-criterion verdicts, guideline citations, highlights, and concrete improvements, written back in your chosen language.

There's also a run-time/authoring **architecture explainer** screen (`/agentic-rounds`) that visualises how the pieces below fit together during a live encounter.

---

## Architecture

Samvaad is **all-Gemini** and runs the real-time voice **directly from the browser** — there is no voice worker, no LiveKit, no media server. The browser opens the Gemini Live WebSocket itself using a short-lived token; the API key never leaves the backend.

```
┌──────────────────────── Browser — React 18 + Three.js (r3f/drei) ─────────────────────────┐
│                                                                                            │
│    3D clinic scene            ExamineOverlay                     DebriefScreen              │
│    (Polyclinic.tsx)           history · tests · dx · rx          graded rubric + citations  │
│         │  mic 16 kHz PCM            │  logged actions                    ▲ evaluation JSON  │
│         ▼                            ▼                                    │                  │
│   ┌───────────────────┐        ┌──────────────┐                  ┌────────┴────────┐         │
│   │  Conversation     │        │    Store     │─── encounter ───▶│ useAttending-   │         │
│   │  voice/*          │        │  (single     │      log         │ Debrief         │         │
│   │  24 kHz playback  │◀──────▶│  source of   │                  └────────┬────────┘         │
│   │  barge-in · trans.│        │  truth)      │                           │                  │
│   └────────┬──────────┘        └──────────────┘                           │                  │
└────────────│──────────────────────────────────────────────────────────────│─────────────────┘
             │ Live WebSocket                    ephemeral token (single-use) │ POST /agent/debrief
             │ (native STT+dialog+TTS)                        ▲               │
             ▼                                                │               ▼
   ┌────────────────────────────┐              ┌──────────────┴───────────────────────────────┐
   │  Gemini Live API           │              │           FastAPI backend  (:8787)           │
   │  gemini-3.1-flash-live-    │◀──── mint ───│  POST /voice/gemini-token   (mint, uses=1)   │
   │  preview  (native audio)   │              │  POST /agent/debrief        → gemini-3.5-flash│
   └────────────────────────────┘              │  POST /agent/triage/classify→ gemini-3.5-flash│
                                               │  GEMINI_API_KEY  — server-side only          │
                                               └──────────────────────────────────────────────┘
```

**Voice layer (`src/voice/`).** The `Conversation` class connects `@google/genai` straight to the Live WebSocket with the ephemeral token as its key. Mic audio is captured in a dedicated 16 kHz `AudioContext`, downsampled and PCM-encoded, and streamed continuously; the patient's 24 kHz PCM is parsed from the mime rate and scheduled on a playback queue through a gain + analyser node (the analyser tap drives lip-sync). Input and output transcription are both enabled for subtitles. Language is prompt-locked in the persona because native-audio models have no hard `language_code` flag — `buildPersona(case, setting, language)` bakes the language directive in, and the greeting re-asserts it. `conversationStore.ts` caches one session per room and rebuilds it when the patient changes.

**Grading (`src/agents/` + backend).** When the consult ends, `useAttendingDebrief` posts the encounter log, the case's OSCE **rubric**, and a **registry slice** — the only guideline recommendations the rubric is allowed to cite — to `/agent/debrief`. The backend calls `gemini-3.5-flash` with a Pydantic `response_schema` so the reply is structured JSON, then the frontend re-validates it with the mirrored Zod schema (`caseEvaluationInput`) before rendering. The registry slice enforces **"cite, don't invent"**: the grader can only reference guidelines that were handed to it, drawn from a curated registry (`src/data/guidelines.ts`, e.g. NICE guidance) — so a citation can never be fabricated.

**Triage (`/agent/triage/classify`).** A one-shot `gemini-3.5-flash` call maps a chief complaint + vitals to a three-level acuity (`critical | urgent | stable`) with the red flags that drove the call.

**Token mint & secrets.** `/voice/gemini-token` mints a single-use Gemini Live ephemeral token (`uses=1`, ~30-min TTL) via the `google-genai` SDK. The browser only ever holds that short-lived token. `GEMINI_API_KEY` stays on the server. Non-localhost `/agent/*` and `/voice/*` traffic is gated by a shared secret; in production a Vercel Edge middleware injects it and proxies to the hosted backend.

**State.** One `Store` class exposed through React's `useSyncExternalStore` — no Redux, no Zustand. It holds the current screen, the selected clinic/language, the active patient and their action logs, and the finished-encounter snapshot the debrief reads from.

### Model routing

| Job | Model | Why |
|---|---|---|
| Patient voice — real-time dialogue in the chosen language | `gemini-3.1-flash-live-preview` | Native-audio Live API: low-latency STT + dialogue + TTS in one socket, with barge-in |
| Attending debrief — structured OSCE grading | `gemini-3.5-flash` | `response_schema` JSON; clinical reasoning under a citation allowlist |
| ER triage — one-shot acuity classification | `gemini-3.5-flash` | Fast, deterministic 3-level ESI-style call |
| *(fallback, not wired in)* hard language-lock for low-resource languages | `gemini-live-2.5-flash` | Half-cascade with an explicit `speech_config.language_code` if native audio drifts |

Every model here is on the hackathon's sanctioned Gemini stack.

### Tech stack

| Layer | Tech |
|---|---|
| Frontend | React 18 · TypeScript · Vite |
| 3D | Three.js via `@react-three/fiber` + `@react-three/drei` |
| Voice | Gemini Live API over WebSocket via `@google/genai` (browser-direct) |
| Backend | FastAPI · `google-genai` SDK · Pydantic response schemas · SlowAPI rate limiting |
| Validation | Zod (frontend) mirroring Pydantic (backend) for grader I/O |
| State | Single `Store` + `useSyncExternalStore` |
| Design | "Clinical Calm" pastel system (teal + coral), Manrope, hairline borders |

### Content

Roughly **240 authored patient cases** across **24 specialties**, ~**107** medications, a test/panel catalogue, treatments, and a curated guideline registry that the grader cites into. Deterministic invariant checks (`npm run verify`) guard the data — bed/queue integrity, triage priority rules, 3D-scene collision, and that every rubric citation resolves in the registry.

---

## Repo layout

```
src/
  game/               # Store, types, Language + Clinic enums — single source of truth
  data/               # Cases, tests, treatments, medications, guidelines, rubrics (pure data)
  voice/              # Gemini Live Conversation, per-room cache, persona builder
  agents/             # Debrief request builder, custom-tool + evaluation Zod schemas, grading hook
  components/         # React screens (splash → clinic → encounter → exam → debrief)
  components/three/   # 3D clinic scene, in-scene voice panel, characters
  styles/             # Clinical Calm palette tokens + global CSS
backend/
  server.py           # FastAPI: /voice/gemini-token, /agent/debrief, /agent/triage/classify, /health
scripts/verify/       # Deterministic data-integrity + scene + rubric-citation checks
scripts/test/         # Zod-schema and command tests
.claude/skills/       # Authoring skills (rubric author, guideline curator, verify, …)
```

---

## Getting it running

### Prerequisites

- **Node.js 22+** (the `verify`/`test` scripts run `.ts` natively via type-stripping)
- **Python 3.11+**
- A Chromium-based browser and microphone permission
- A **`GEMINI_API_KEY`** — the *only* key you need ([get one from Google AI Studio](https://ai.google.dev/gemini-api/docs/quickstart))

### 1 · Frontend deps

```bash
npm install
```

### 2 · Backend

```bash
cd backend
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt      # Windows: .venv\Scripts\python -m pip install -r requirements.txt
```

### 3 · Secrets

```bash
cp backend/.env.example backend/.env.local
```

Then set your key in `backend/.env.local`:

```env
GEMINI_API_KEY=...                 # required — the only key; used for voice, grading, and triage
BACKEND_SHARED_SECRET=             # optional — gates non-localhost /agent and /voice traffic
```

### 4 · Run (two terminals)

```bash
# Terminal 1 — FastAPI backend (mints tokens, grades, triages)
backend/.venv/bin/python backend/server.py            # Windows: backend\.venv\Scripts\python backend\server.py
# Listens on http://127.0.0.1:8787

# Terminal 2 — frontend
npm run dev
# Vite serves http://localhost:5173 and proxies /agent/* and /voice/* to :8787
```

Open **http://localhost:5173**, grant microphone access, pick a clinic and a language, and start talking to your first patient.

### Scripts

```bash
npm run build      # tsc + vite build
npm run preview    # preview the production build
npm run verify     # deterministic invariants over src/data/* — run after editing cases/tests/rubrics
npm run test       # schema + command tests
```

> **Note on Windows dev machines:** scripts invoke `node node_modules/<pkg>/bin/<entry>.js` instead of the `.bin` shims, because some corporate group policies block the compiled `.exe` wrappers. Keep this pattern for any new script.

---

## Scope

**In:** everything above — real-time multilingual voice consultations, the 3D clinic, tests/imaging/diagnosis/prescribing, and guideline-cited OSCE grading, all on the Gemini stack.

**Out (by design):** persistent user accounts, multiplayer, and any claim of clinical accuracy. Cases are synthetic; the medication table is curated for the simulation, not a formulary.

---

## References

1. *Medical Council of India's New Competency-Based Curriculum for Medical Graduates: A Critical Appraisal* — [PMC6532388](https://pmc.ncbi.nlm.nih.gov/articles/PMC6532388/)
2. *Clinical Reasoning Skills Among Second-Phase Medical Students in West Bengal, India* — [PMC11456746](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC11456746/)
3. *Language diversity and challenges to communication in Indian emergency departments* — [PMC8459521](https://pmc.ncbi.nlm.nih.gov/articles/PMC8459521/)
4. *Doctor-patient ratio in India — government statement* — [Business Standard](https://www.business-standard.com/article/pti-stories/doctor-patient-ratio-in-india-less-than-who-prescribed-norm-of-1-1000-govt-119111901421_1.html) · *state-wise distribution, 2024* — [Edufever](https://www.edufever.com/doctor-patient-ratio-india-who-target-south-india-leads-rural-gaps/)
5. *Simulation-based medical teaching and learning* — [PMC3195067](https://pmc.ncbi.nlm.nih.gov/articles/PMC3195067/)
6. *The impact of simulation-based training in medical education: A review (2024)* — [Medicine (Lippincott)](https://journals.lww.com/md-journal/fulltext/2024/07050/the_impact_of_simulation_based_training_in_medical.22.aspx)
7. *Impact of Simulation-Based Learning under Competency-Based Medical Education in India* — [PMC12294687](https://pmc.ncbi.nlm.nih.gov/articles/PMC12294687/)

---

## License

Private — hackathon submission. Not licensed for redistribution.
