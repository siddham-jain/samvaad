/**
 * Real-time voice conversation, backed by the Gemini Live API.
 *
 * The browser connects DIRECTLY to the Gemini Live WebSocket using a
 * short-lived ephemeral token minted by the backend (POST /voice/gemini-token).
 * There is no LiveKit room and no Python worker — Gemini Live does STT, the
 * patient dialog (native audio, in the trainee's chosen language), and TTS in
 * one bidirectional session.
 *
 * The public API surface is kept identical to the legacy push-to-talk /
 * LiveKit implementations so existing consumers (FloatingVoicePanel,
 * EncounterScreen, DockedVoicePanel, ExamineOverlay, conversationStore) keep
 * compiling and behaving the same:
 *   - `init()` opens the mic + connects the session and triggers the greeting.
 *   - `startListening()` / `stopListeningAndRespond()` are no-ops — real-time
 *     means the mic is always open; Gemini's VAD owns turn boundaries.
 *   - Barge-in is native: when the trainee speaks over the patient, Gemini
 *     sends `interrupted` and we flush the playback queue instantly.
 *   - `getMouthAmplitude()` reads an AnalyserNode tapped onto the patient
 *     playback bus, so the 3D face lip-sync still works.
 *   - Transcripts (both sides) come from Gemini input/output transcription.
 */

import { GoogleGenAI, Modality, type Session, type LiveServerMessage } from '@google/genai';
import type { ChatMessage } from './claude';
import type { Language } from '../game/language';

const FALLBACK_PERSONA =
  'You are a patient speaking to a doctor. Keep replies to 1–2 short spoken sentences. ' +
  'Output spoken dialogue only — no stage directions, no asterisks, no brackets.';
const FALLBACK_INITIAL: { role: 'assistant'; content: string } = {
  role: 'assistant',
  content: 'Hi doc.',
};
const FALLBACK_GREETING =
  'The doctor has just walked up. Open the conversation in character by saying what is worrying you. One or two short sentences.';

// Gemini prebuilt voices, split by rough gender lean. Picked deterministically
// per case so the spoken voice is stable across reconnects.
const GEMINI_VOICES: Record<'M' | 'F', string[]> = {
  M: ['Puck', 'Charon', 'Fenrir'],
  F: ['Aoede', 'Kore', 'Leda'],
};

function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function pickVoice(caseId: string, gender: 'M' | 'F'): string {
  const pool = GEMINI_VOICES[gender];
  return pool[hashString(`${caseId}-voice`) % pool.length];
}

export type ConversationStatus =
  | 'uninitialized'
  | 'loading'
  | 'ready'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'error';

export interface SubtitleEvent {
  who: 'patient' | 'you';
  text: string;
  partial?: boolean;
}

export type PatientEmotion = 'neutral' | 'pain' | 'fear' | 'relief' | 'confused';

export interface ConversationListeners {
  onStatus?: (status: ConversationStatus, detail?: string) => void;
  onProgress?: (msg: string) => void;
  onSubtitle?: (sub: SubtitleEvent) => void;
  onError?: (err: string) => void;
  onEmotion?: (e: PatientEmotion) => void;
}

function detectEmotion(text: string): PatientEmotion {
  const t = text.toLowerCase();
  if (/\b(hurts?|pain(?:ful)?|ache|aching|ow|ouch|sore|burn(?:s|ing)?|sharp|throb|stab|rip(?:ping)?|tear(?:ing)?|crush(?:ing)?|killing me|agony|can'?t breathe|chest)\b/.test(t)) return 'pain';
  if (/\b(scared|afraid|frightened|terrified|worr(?:ied|y)|nervous|anxious|help me|please help|dying|die|gonna die|save me)\b/.test(t)) return 'fear';
  if (/\b(okay|i'?m okay|fine|better|good now|thanks|thank you|relieved?|easier|breathing better|no more pain)\b/.test(t)) return 'relief';
  if (/\b(i don'?t (?:know|understand)|not sure|confused|what does that mean|what do you mean|sorry what)\b/.test(t)) return 'confused';
  return 'neutral';
}

export interface ConversationOptions {
  systemPrompt?: string;
  initialMessage?: { role: 'assistant'; content: string };
  /** Speaker gender ('M'|'F') — picks the Gemini prebuilt voice. */
  voiceGender?: 'M' | 'F';
  /** Stable case id — used for logging + deterministic voice pick. */
  caseId?: string;
  /** Language the patient speaks. Baked into the system prompt already; kept
   *  for the greeting/token requests. */
  language?: Language;
  /** Instruction sent to the live session to trigger the opening greeting. */
  greetingInstruction?: string;
  /** Preserved for back-compat. Ignored. */
  voice?: string;
  /** If set, persist/restore the conversation history to localStorage. */
  storageKey?: string;
}

interface GeminiTokenResponse {
  token: string;
  model: string;
}

async function fetchGeminiToken(opts: {
  caseId: string;
  systemPrompt: string;
  initialLine: string;
  gender: 'M' | 'F';
  language: Language;
}): Promise<GeminiTokenResponse> {
  const r = await fetch('/voice/gemini-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      caseId: opts.caseId,
      systemPrompt: opts.systemPrompt,
      initialLine: opts.initialLine,
      gender: opts.gender,
      language: opts.language,
    }),
  });
  if (!r.ok) throw new Error(`/voice/gemini-token ${r.status}: ${await r.text().catch(() => '')}`);
  return r.json();
}

// ── PCM helpers ─────────────────────────────────────────────────────────
function base64FromBytes(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function bytesFromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Nearest-neighbour decimation to 16 kHz — good enough for STT and cheap. */
function downsampleTo16k(input: Float32Array, inRate: number): Float32Array {
  if (inRate === 16000) return input;
  const ratio = inRate / 16000;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) out[i] = input[Math.floor(i * ratio)];
  return out;
}

function floatToPcm16(f: Float32Array): Int16Array {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function parseRate(mime: string | undefined): number {
  if (!mime) return 24000;
  const m = /rate=(\d+)/.exec(mime);
  return m ? parseInt(m[1], 10) : 24000;
}

export class Conversation {
  private messages: ChatMessage[] = [];
  private listeners: ConversationListeners = {};
  private status: ConversationStatus = 'uninitialized';

  // Gemini Live session
  private ai: GoogleGenAI | null = null;
  private session: Session | null = null;
  private disposing = false;

  // Playback (patient audio) — shared AudioContext, 24 kHz PCM queue.
  private audioCtx: AudioContext;
  private outGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private ampBuf: Uint8Array;
  private scheduledSources = new Set<AudioBufferSourceNode>();
  private pendingSources = 0;
  private playHead = 0;

  // Capture (mic) — dedicated 16 kHz context + ScriptProcessor.
  private captureCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private micProcessor: ScriptProcessorNode | null = null;
  private micMuted = false;

  // Turn state machine
  private userTurnBuf = '';
  private userTurnOpen = false;
  private assistantTurnBuf = '';
  private turnComplete = false;

  private systemPrompt: string;
  private initialMessage: { role: 'assistant'; content: string };
  private voiceGender: 'M' | 'F';
  private voiceName: string;
  private caseId: string;
  private language: Language;
  private greetingInstruction: string;
  private storageKey: string | null = null;

  private messageSubscribers = new Set<(msgs: ReadonlyArray<ChatMessage>) => void>();
  private currentEmotion: PatientEmotion = 'neutral';

  constructor(
    audioCtx: AudioContext,
    listeners: ConversationListeners = {},
    options: ConversationOptions = {}
  ) {
    this.audioCtx = audioCtx;
    this.listeners = listeners;
    this.systemPrompt = options.systemPrompt ?? FALLBACK_PERSONA;
    this.initialMessage = options.initialMessage ?? FALLBACK_INITIAL;
    this.voiceGender = options.voiceGender ?? 'M';
    this.caseId = options.caseId ?? 'unknown';
    this.language = options.language ?? 'en';
    this.greetingInstruction = options.greetingInstruction ?? FALLBACK_GREETING;
    this.voiceName = pickVoice(this.caseId, this.voiceGender);
    this.storageKey = options.storageKey ?? null;
    this.ampBuf = new Uint8Array(1024);

    const restored = this.loadMessages();
    this.messages = restored && restored.length > 0 ? restored : [this.initialMessage];
  }

  private saveMessages() {
    if (!this.storageKey) return;
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.messages));
    } catch { /* quota or privacy-mode — silently ignore */ }
  }

  private loadMessages(): ChatMessage[] | null {
    if (!this.storageKey) return null;
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return null;
      return parsed.filter(
        (m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'
      );
    } catch {
      return null;
    }
  }

  setListeners(listeners: ConversationListeners) {
    this.listeners = listeners;
  }

  getStatus(): ConversationStatus {
    return this.status;
  }

  getMessages(): ReadonlyArray<ChatMessage> {
    return [...this.messages];
  }

  subscribeMessages(fn: (msgs: ReadonlyArray<ChatMessage>) => void): () => void {
    this.messageSubscribers.add(fn);
    return () => { this.messageSubscribers.delete(fn); };
  }

  private emitMessages() {
    const snap = [...this.messages];
    this.messageSubscribers.forEach((fn) => fn(snap));
  }

  /** Live mouth amplitude from the AnalyserNode tapped onto the patient
   *  playback bus. 0..1, usable directly as a mouth-open factor. */
  getMouthAmplitude(): number {
    if (!this.analyser) return 0;
    if (this.ampBuf.length !== this.analyser.frequencyBinCount) {
      this.ampBuf = new Uint8Array(this.analyser.frequencyBinCount);
    }
    this.analyser.getByteTimeDomainData(this.ampBuf as any);
    let sum = 0;
    const n = this.ampBuf.length;
    for (let i = 0; i < n; i++) {
      const d = (this.ampBuf[i] - 128) / 128;
      sum += d * d;
    }
    const rms = Math.sqrt(sum / n);
    return Math.min(1, rms * 3.2);
  }

  getCurrentEmotion(): PatientEmotion {
    return this.currentEmotion;
  }

  private setEmotion(e: PatientEmotion) {
    if (e === this.currentEmotion) return;
    this.currentEmotion = e;
    this.listeners.onEmotion?.(e);
  }

  private setStatus(s: ConversationStatus, detail?: string) {
    this.status = s;
    this.listeners.onStatus?.(s, detail);
  }

  // ── Playback bus ──────────────────────────────────────────────────────
  private ensurePlaybackBus() {
    if (this.outGain) return;
    const gain = this.audioCtx.createGain();
    gain.gain.value = 1;
    gain.connect(this.audioCtx.destination);
    const analyser = this.audioCtx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.55;
    gain.connect(analyser); // read-only tap; not connected to destination
    this.outGain = gain;
    this.analyser = analyser;
    this.ampBuf = new Uint8Array(analyser.frequencyBinCount);
  }

  private enqueuePcm(base64: string, rate: number) {
    if (!this.outGain) return;
    const bytes = bytesFromBase64(base64);
    const n = Math.floor(bytes.byteLength / 2);
    if (n === 0) return;
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, n);
    const f32 = new Float32Array(n);
    for (let i = 0; i < n; i++) f32[i] = pcm[i] / 32768;
    const buf = this.audioCtx.createBuffer(1, n, rate);
    buf.copyToChannel(f32, 0);
    const src = this.audioCtx.createBufferSource();
    src.buffer = buf;
    src.connect(this.outGain);
    const startAt = Math.max(this.audioCtx.currentTime, this.playHead);
    try { src.start(startAt); } catch { return; }
    this.playHead = startAt + buf.duration;
    this.pendingSources++;
    this.scheduledSources.add(src);
    src.onended = () => {
      this.scheduledSources.delete(src);
      this.pendingSources = Math.max(0, this.pendingSources - 1);
      if (this.pendingSources === 0 && this.turnComplete) {
        this.turnComplete = false;
        this.setStatus('ready');
      }
    };
  }

  private flushPlayback() {
    for (const s of this.scheduledSources) {
      try { s.onended = null; s.stop(); } catch { /* noop */ }
    }
    this.scheduledSources.clear();
    this.pendingSources = 0;
    this.playHead = 0;
  }

  // ── Server message state machine ──────────────────────────────────────
  private handleServerMessage(msg: LiveServerMessage) {
    const sc = msg.serverContent;
    if (!sc) return;

    // User speech transcription (committed chunks).
    const inT = sc.inputTranscription?.text;
    if (inT) {
      this.userTurnBuf += inT;
      this.userTurnOpen = true;
      if (this.status !== 'listening') this.setStatus('listening');
      this.listeners.onSubtitle?.({ who: 'you', text: this.userTurnBuf, partial: true });
    }

    // Model (patient) speech transcription — arrival means the user's turn
    // is over.
    const outT = sc.outputTranscription?.text;
    if (outT) {
      this.finalizeUserTurn();
      this.assistantTurnBuf += outT;
      this.setEmotion(detectEmotion(this.assistantTurnBuf));
      if (this.status !== 'speaking') this.setStatus('speaking');
      this.listeners.onSubtitle?.({ who: 'patient', text: this.assistantTurnBuf, partial: true });
    }

    // Patient audio.
    const parts = sc.modelTurn?.parts ?? [];
    for (const part of parts) {
      const data = part.inlineData?.data;
      if (data) {
        this.finalizeUserTurn();
        this.enqueuePcm(data, parseRate(part.inlineData?.mimeType));
        if (this.status !== 'speaking') this.setStatus('speaking');
      }
    }

    // Barge-in: the trainee spoke over the patient. Stop playback now.
    if (sc.interrupted) {
      this.flushPlayback();
      this.finalizeAssistantTurn();
    }

    if (sc.turnComplete) {
      this.finalizeAssistantTurn();
      this.turnComplete = true;
      if (this.pendingSources === 0) {
        this.turnComplete = false;
        this.setStatus('ready');
      }
    }
  }

  private finalizeUserTurn() {
    if (!this.userTurnOpen) return;
    const final = this.userTurnBuf.trim();
    this.userTurnBuf = '';
    this.userTurnOpen = false;
    if (final) {
      this.listeners.onSubtitle?.({ who: 'you', text: final });
      this.messages.push({ role: 'user', content: final });
      this.saveMessages();
      this.emitMessages();
    }
    this.setStatus('thinking', 'Thinking…');
  }

  private finalizeAssistantTurn() {
    const final = this.assistantTurnBuf.trim();
    this.assistantTurnBuf = '';
    if (!final) return;
    this.setEmotion(detectEmotion(final));
    this.listeners.onSubtitle?.({ who: 'patient', text: final });
    this.messages.push({ role: 'assistant', content: final });
    this.saveMessages();
    this.emitMessages();
  }

  // ── Mic capture ───────────────────────────────────────────────────────
  private async startCapture() {
    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    let capCtx: AudioContext;
    try {
      capCtx = new AudioContext({ sampleRate: 16000 });
    } catch {
      capCtx = new AudioContext();
    }
    this.captureCtx = capCtx;
    if (capCtx.state === 'suspended') {
      try { await capCtx.resume(); } catch { /* noop */ }
    }
    const source = capCtx.createMediaStreamSource(this.mediaStream);
    const proc = capCtx.createScriptProcessor(4096, 1, 1);
    const sink = capCtx.createGain();
    sink.gain.value = 0; // silent sink — we don't want to monitor the mic
    proc.onaudioprocess = (e) => {
      if (this.micMuted || !this.session) return;
      const input = e.inputBuffer.getChannelData(0);
      const ds = downsampleTo16k(input, capCtx.sampleRate);
      const pcm = floatToPcm16(ds);
      const b64 = base64FromBytes(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      try {
        this.session.sendRealtimeInput({ audio: { data: b64, mimeType: 'audio/pcm;rate=16000' } });
      } catch { /* session closing */ }
    };
    source.connect(proc);
    proc.connect(sink);
    sink.connect(capCtx.destination);
    this.micProcessor = proc;
  }

  private stopCapture() {
    if (this.micProcessor) {
      try { this.micProcessor.onaudioprocess = null; this.micProcessor.disconnect(); } catch { /* noop */ }
      this.micProcessor = null;
    }
    if (this.mediaStream) {
      try { this.mediaStream.getTracks().forEach((t) => t.stop()); } catch { /* noop */ }
      this.mediaStream = null;
    }
    if (this.captureCtx) {
      try { void this.captureCtx.close(); } catch { /* noop */ }
      this.captureCtx = null;
    }
  }

  async init() {
    if (this.status !== 'uninitialized') return;
    this.disposing = false;
    this.setStatus('loading');

    try {
      this.listeners.onProgress?.('Requesting voice session…');
      const initialLine = this.initialMessage.content;
      const tok = await fetchGeminiToken({
        caseId: this.caseId,
        systemPrompt: this.systemPrompt,
        initialLine,
        gender: this.voiceGender,
        language: this.language,
      });

      if (this.audioCtx.state === 'suspended') {
        try { await this.audioCtx.resume(); } catch { /* noop */ }
      }
      this.ensurePlaybackBus();

      this.listeners.onProgress?.('Connecting to Gemini Live…');
      // The ephemeral token IS the API key for the browser; v1alpha is
      // required for the Live/preview surface.
      this.ai = new GoogleGenAI({ apiKey: tok.token, httpOptions: { apiVersion: 'v1alpha' } });
      this.session = await this.ai.live.connect({
        model: tok.model,
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: this.systemPrompt,
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: this.voiceName } },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
        callbacks: {
          onopen: () => this.listeners.onProgress?.('Live.'),
          onmessage: (m: LiveServerMessage) => this.handleServerMessage(m),
          onerror: (e: ErrorEvent) => {
            if (this.disposing) return;
            const msg = e?.message ?? 'Gemini Live error';
            console.error('Gemini Live error:', e);
            this.setStatus('error', msg);
            this.listeners.onError?.(msg);
          },
          onclose: () => {
            if (this.disposing) return;
            console.warn('Gemini Live session closed');
          },
        },
      });

      this.listeners.onProgress?.('Enabling microphone…');
      this.micMuted = false;
      await this.startCapture();

      this.setStatus('ready');
      this.listeners.onSubtitle?.({ who: 'patient', text: '…' });
      this.setEmotion(detectEmotion(initialLine));

      // Trigger the opening greeting (in the selected language).
      this.session.sendClientContent({
        turns: [{ role: 'user', parts: [{ text: this.greetingInstruction }] }],
        turnComplete: true,
      });
      this.setStatus('thinking', 'Thinking…');
    } catch (err: any) {
      const msg = err?.message ?? String(err);
      console.error('Conversation init failed:', err);
      this.setStatus('error', msg);
      this.listeners.onError?.(msg);
      throw err;
    }
  }

  /** Back-compat: real-time means mic is always live. Un-mutes. */
  async startListening() {
    if (this.status === 'uninitialized') return;
    this.micMuted = false;
  }

  /** Back-compat no-op. Gemini VAD decides turn boundaries. */
  async stopListeningAndRespond() {
    /* no-op */
  }

  cancel() {
    this.micMuted = true;
    this.flushPlayback();
    this.setStatus('ready');
  }

  /** Make the patient speak ONE short farewell and resolve only after the
   *  audio has finished. Mutes the mic first so the goodbye can't trigger a
   *  follow-up turn. */
  async sayFarewell(): Promise<void> {
    this.setStatus('thinking', 'Saying goodbye…');
    this.listeners.onSubtitle?.({ who: 'patient', text: '…' });
    this.micMuted = true;

    if (this.session) {
      try {
        this.session.sendClientContent({
          turns: [{
            role: 'user',
            parts: [{
              text:
                'The visit is over. Say a short, warm goodbye — one or two short sentences, ' +
                'in character and in your language. Do NOT ask any questions. Then stop.',
            }],
          }],
          turnComplete: true,
        });
      } catch (err) {
        console.error('[farewell] send failed:', err);
      }

      // Wait until the patient starts, then finishes, speaking. Cap 8 s.
      const deadline = Date.now() + 8000;
      let sawSpeaking = false;
      while (Date.now() < deadline) {
        if (this.status === 'speaking') sawSpeaking = true;
        if (sawSpeaking && this.status !== 'speaking' && this.pendingSources === 0) break;
        await new Promise((r) => window.setTimeout(r, 100));
      }
      await new Promise((r) => window.setTimeout(r, 300));
    }

    if (this.storageKey) {
      try { localStorage.removeItem(this.storageKey); } catch { /* noop */ }
    }
    this.setStatus('ready');
  }

  /** Text-chat turn (dormant path — kept for API compat). Routes the typed
   *  message through the live session as a client-content turn. */
  async sendTextMessage(text: string, _opts?: { speak?: boolean }): Promise<void> {
    const clean = text.trim();
    if (!clean || !this.session || this.status !== 'ready') return;
    this.listeners.onSubtitle?.({ who: 'you', text: clean });
    this.messages.push({ role: 'user', content: clean });
    this.saveMessages();
    this.emitMessages();
    this.setStatus('thinking', 'Thinking…');
    try {
      this.session.sendClientContent({
        turns: [{ role: 'user', parts: [{ text: clean }] }],
        turnComplete: true,
      });
    } catch (err: any) {
      this.listeners.onError?.(`send failed: ${err?.message ?? err}`);
      this.setStatus('ready');
    }
  }

  reset() {
    this.cancel();
    this.messages = [this.initialMessage];
    this.emitMessages();
    if (this.storageKey) {
      try { localStorage.removeItem(this.storageKey); } catch { /* noop */ }
    }
  }

  dispose() {
    this.disposing = true;
    this.stopCapture();
    this.flushPlayback();
    if (this.session) {
      try { this.session.close(); } catch { /* noop */ }
      this.session = null;
    }
    this.ai = null;
    if (this.outGain) {
      try { this.outGain.disconnect(); } catch { /* noop */ }
      this.outGain = null;
    }
    this.analyser = null;
    this.setStatus('uninitialized');
  }
}
