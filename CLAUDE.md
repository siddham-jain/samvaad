# medkit — Claude Code project notes

Browser-based ER + polyclinic clinical training simulator. Doctor-POV game: new patients arrive at triage, you diagnose, order tests, treat, disposition. Voice conversations with the patient run real-time over the **Gemini Live API** — the browser connects directly to the Live WebSocket (STT + native-audio dialog + TTS in one session). The trainee picks a language and the AI patient converses **entirely in it** (English / Hindi / Kannada / French / Spanish / German). Polyclinic is a second flow — one outpatient at a time, tests resolve instantly.

## Tech stack

- **Frontend:** React 18 + TypeScript + Vite, Three.js via `@react-three/fiber` and `@react-three/drei`.
- **Voice:** Gemini Live API (`gemini-3.1-flash-live-preview`, native audio). The browser (`@google/genai`) connects DIRECTLY to the Live WebSocket using a short-lived ephemeral token minted by the backend. Mic is captured as 16 kHz PCM (AudioWorklet/ScriptProcessor), patient audio plays back as 24 kHz PCM. No LiveKit, no Python voice worker. See `src/voice/conversation.ts`.
- **Backend HTTP:** FastAPI at `http://127.0.0.1:8787` — mints Gemini ephemeral tokens (`/voice/gemini-token`), runs structured grading (`/agent/debrief`) and triage (`/agent/triage/classify`). Uses the `google-genai` SDK. `GEMINI_API_KEY` is server-side only.
- **LLM routing:** patient voice = `gemini-3.1-flash-live-preview`; attending grading + triage = `gemini-3.5-flash` (structured JSON via `response_schema`).
- **State:** single `Store` class with `useSyncExternalStore` (see `src/game/store.ts`). No Redux/Zustand — don't add one.

## Key files (what to read first)

- `src/game/store.ts` — single source of truth for all game state (ER beds, polyclinic, notifications, archive).
- `src/game/types.ts` — `PatientCase`, `ActivePatient`, `GameState`.
- `src/data/patients.ts` / `polyclinicPatients.ts` / `tests.ts` / `treatments.ts` / `medications.ts` — pure data files.
- `src/components/three/Polyclinic.tsx` — polyclinic 3D scene, currently active area of work.
- `src/voice/conversation.ts` — `Conversation` class, Gemini Live real-time session (mic 16 kHz PCM capture, 24 kHz PCM playback queue, input/output transcription, barge-in flush, lip-sync analyser tap). Public API unchanged from the old LiveKit version.
- `src/voice/conversationStore.ts` — per-bed conversation cache; threads the selected language into the persona/greeting; T-toggle and patient-leaves dispose explicitly.
- `src/voice/patientPersona.ts` — system prompt builder. Adult vs pediatric (parent speaks for child). Language-aware: `buildPersona(case, setting, language)` locks the spoken language; `buildGreetingInstruction(language)` triggers the in-language opening.
- `src/game/language.ts` — `Language` type + label/icon/BCP-47 maps. Mirror of `clinic.ts`; drives the GP-room language picker.
- `src/voice/claude.ts` — now just the shared `ChatMessage` type (the Anthropic client is gone).
- `src/agents/useAttendingDebrief.ts` / `customTools.ts` — grading: one `fetch('/agent/debrief')` validated by the `caseEvaluationInput` Zod schema in `customTools.ts`.
- `backend/server.py` — FastAPI: `/voice/gemini-token`, `/agent/debrief`, `/agent/triage/classify`. All Gemini.
- `spec.md` — hackathon submission plan.

## Commands

- `npm run dev` — Vite dev server.
- `npm run build` — tsc + vite build.
- `npm run preview` — preview production build.
- `npm run verify` — deterministic invariant checks on `src/data/*` (see `.claude/skills/medkit-verify-simulation.md`). Run after every data/type/store edit.
- Backend (FastAPI): `backend/.venv/bin/python backend/server.py` (macOS/Linux) or `backend/.venv/Scripts/python.exe backend/server.py` (Windows) — listens on 8787, hosts the Gemini token mint + grading + triage. Single process; there is no separate voice worker anymore.
- Requires `GEMINI_API_KEY` in `backend/.env.local` (copy from `.env.example`).

### Running node-binary wrappers on this machine

Group policy on BrynQ dev machines blocks `.exe` wrappers under `node_modules/.bin/` — this hits `tsx.exe`, `vite.exe`, `tsc.exe`, `npx`, and anything else that gets compiled to a shim executable. Symptom: `This program is blocked by group policy`.

Workarounds baked into the repo:
- `npm run dev` → `node node_modules/vite/bin/vite.js`
- `npm run build` → `node node_modules/typescript/bin/tsc && node node_modules/vite/bin/vite.js build`
- `npm run verify` → `node scripts/verify/run-all.ts` (Node 22+ runs `.ts` natively via type-stripping)

When adding a new script that would normally invoke a binary wrapper, use the same `node node_modules/<pkg>/bin/<entry>.js` pattern. Do not add `tsx` as a devDependency.

## How to work in this repo

- **Keep changes minimal.** Bug fix = bug fix. Don't refactor adjacent code "while you're there."
- **Data files are data.** If you're adding a new case/test/medication, edit the data file — don't plumb new shape through the store unless the game mechanic genuinely changed.
- **Three.js scene edits:** the polyclinic and ER rooms have fixed floor/wall dimensions. New meshes must respect the floor plane and not overlap existing furniture — verify by running the dev server and rotating the camera, not by eyeballing numbers.
- **No new state libraries.** The `Store` class handles everything. If you need derived state, compute it in a selector or in the component.
- **Voice runs over the network.** The browser connects straight to Gemini Live over WebSocket via an ephemeral token; there's nothing to preload on the frontend. The mic-capture worklet + PCM playback queue live in `src/voice/conversation.ts`.
- **Language locking is prompt-driven.** `gemini-3.1-flash-live-preview` is native-audio and has no hard `language_code` flag — the persona's language directive is what keeps the patient in the chosen language. If a low-resource language (e.g. Kannada) drifts, the fallback is half-cascade `gemini-live-2.5-flash` + `speech_config.language_code`.

## Model routing

| Call | Model | Why |
|---|---|---|
| Patient voice (Gemini Live, native audio, chosen language) | `gemini-3.1-flash-live-preview` | Real-time low-latency dialog + barge-in |
| Attending debrief grading (structured JSON) | `gemini-3.5-flash` | `response_schema`; clinical reasoning |
| ER triage classify (structured JSON) | `gemini-3.5-flash` | One-shot ESI classification |

When you add a new Gemini-backed feature, route it through the backend (keep `GEMINI_API_KEY` server-side).

## API keys

All keys server-side only, in `backend/.env.local`. The browser never sees them.

- `GEMINI_API_KEY` — the ONLY key. Used by FastAPI for: minting Gemini Live ephemeral tokens (`/voice/gemini-token`), attending debrief grading (`/agent/debrief`), and triage (`/agent/triage/classify`). The browser receives only short-lived, single-use ephemeral tokens (~30-min expiry) — never the real key.
- `BACKEND_SHARED_SECRET` — optional; gates non-localhost `/agent/*` + `/voice/*` traffic.

Vite proxies `/agent/*` and `/voice/*` to `127.0.0.1:8787` in dev. When you add a new Gemini-backed feature, route it through the backend the same way — never put a `VITE_*` / `GEMINI_*` key in the browser bundle.

## Out of scope

- Multi-agent handoffs (Anthropic's feature is still in research preview).
- Outcomes / self-verifying rubrics (wait-list only).
- A persistent user account system — the simulator is single-player, single-shift.
- Any medical claim of clinical accuracy. Cases are plausible but synthetic.

## Don't

- Don't create specialist sub-agents (`triage-expert`, `pharmacology-expert`, …). Use skills in `.claude/skills/` and let Claude compose them.
- Don't write long rigid bullet lists of rules here — Opus 4.7 follows them literally and over-triggers. Encode hard rules as hooks or lint instead.
- Don't commit `.env.local`, voice sample clips over 1 MB, or anything under `node_modules/`, `backend/.venv/`, `dist/`.
