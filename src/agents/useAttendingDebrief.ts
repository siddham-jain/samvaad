// Hook that drives an end-of-encounter debrief through the Gemini grading
// endpoint (POST /agent/debrief).
//
// One stateless call: POST the DebriefRequest (+ the trainee's chosen
// language) and get back a CaseEvaluationInput JSON, validated with the same
// Zod schema the old Managed-Agents path used. No sessions, no SSE stream.

import { useEffect, useState } from 'react';
import { type CaseEvaluationInput, caseEvaluationInput } from './customTools';
import { type DebriefRequest } from './debriefRequest';
import { store } from '../game/store';

export type DebriefStatus =
  | 'idle'
  | 'starting'
  | 'streaming'
  | 'got-evaluation'
  | 'error'
  | 'aborted';

export interface UseAttendingDebriefResult {
  status: DebriefStatus;
  evaluation: CaseEvaluationInput | null;
  error: string | null;
  /** Retained for API compatibility. Single-call grading doesn't stream a
   *  running narration, so this stays empty. */
  partialNarration: string;
  /** Reset to allow a re-run with a new request. */
  reset: () => void;
}

interface Options {
  enabled?: boolean;
}

export function useAttendingDebrief(
  request: DebriefRequest | null,
  opts: Options = {},
): UseAttendingDebriefResult {
  const enabled = opts.enabled !== false;
  const [status, setStatus] = useState<DebriefStatus>('idle');
  const [evaluation, setEvaluation] = useState<CaseEvaluationInput | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !request) return;

    const ctrl = new AbortController();
    let cancelled = false;
    setStatus('starting');
    setError(null);
    setEvaluation(null);

    void (async () => {
      try {
        const res = await fetch('/agent/debrief', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...request, language: store.getState().language }),
          signal: ctrl.signal,
        });
        if (cancelled) return;
        if (!res.ok) {
          throw new Error(`/agent/debrief ${res.status}: ${await res.text().catch(() => '')}`);
        }
        const json = await res.json();
        if (cancelled) return;
        const parsed = caseEvaluationInput.safeParse(json);
        if (!parsed.success) {
          throw new Error(
            'Grading returned an invalid evaluation: ' +
              parsed.error.issues
                .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
                .join('; '),
          );
        }
        setEvaluation(parsed.data);
        setStatus('got-evaluation');
      } catch (e) {
        if (cancelled) return;
        if (e instanceof DOMException && e.name === 'AbortError') {
          setStatus('aborted');
          return;
        }
        setStatus('error');
        setError(e instanceof Error ? e.message : String(e));
      }
    })();

    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [enabled, request]);

  return {
    status,
    evaluation,
    error,
    partialNarration: '',
    reset: () => {
      setStatus('idle');
      setEvaluation(null);
      setError(null);
    },
  };
}
